import { parseRecordVersion } from './record-version.js';
import { mutualFundApi } from './mutual-fund-api.js';
import { dividendHistory } from './stock-dividends.js';
import { QuoteRateLimitError, requestStockDividends, requestStockQuote, requestNseClosingPrices, requestNseDividends } from './stock-quotes.js';
import stockCatalog from './stock-catalog.json' with { type: 'json' };
import { searchNseDirectory } from './stock-directory.js';
import { stockLedger, StockLedgerError, tradeTypes } from './stocks.js';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { INR, today, validDate, waivesInterest } from './deposits.js';

const keysByIssuer = new Map();
const fields = ['institution', 'principal', 'rate', 'opened', 'matures', 'payout', 'account_reference', 'notes'];
const json = (data, status = 200) => Response.json(data, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});

async function authorized(request, env) {
  const { ACCESS_ISSUER: issuer, ACCESS_AUD: audience, OWNER_EMAIL: email } = env;
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!issuer || !audience || !email || !token || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)) return false;
  try {
    if (!keysByIssuer.has(issuer)) keysByIssuer.set(issuer, createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer)));
    const { payload } = await jwtVerify(token, keysByIssuer.get(issuer), { issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'sub'] });
    return typeof payload.email === 'string' && payload.email.toLowerCase() === email.toLowerCase();
  } catch {
    return false;
  }
}


async function readJson(request) {
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return json({ error: 'Expected JSON.' }, 415);
  try {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let body = '';
    let size = 0;
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      size += chunk.value.byteLength;
      if (size > 8192) {
        await reader.cancel();
        return json({ error: 'Request too large.' }, 413);
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } catch {
    return json({ error: 'Invalid JSON.' }, 400);
  }
}

const stockFields = ['security', 'trade_date', 'type', 'quantity', 'price', 'brokerage', 'charges', 'exchange', 'broker', 'notes', 'split_from', 'split_to', 'total_charges', 'net_amount', 'broker_account_id'];
const cleanText = value => typeof value === 'string' ? value.trim() : '';
const securityKey = value => cleanText(value).toUpperCase();
const validSecurity = value => /^[A-Z0-9][A-Z0-9.&_-]{0,29}$/.test(value);
const integerBetween = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

async function stockDividendsApi(request, db, url) {
  const security = securityKey(url.searchParams.get('security'));
  if (!validSecurity(security)) return json({ error: 'Choose a valid stock symbol.' }, 400);
  if (!['GET', 'POST'].includes(request.method)) return json({ error: 'Method not allowed.' }, 405);
  if (request.method === 'POST' && request.headers.get('Origin') !== url.origin) return json({ error: 'Invalid request origin.' }, 403);
  const { results: trades } = await db.prepare('SELECT * FROM stock_trades WHERE security = ? ORDER BY trade_date, id').bind(security).all();
  if (!trades.length) return json({ error: 'No transactions were found for this stock.' }, 404);
  let source;
  if (request.method === 'POST') {
    const from = trades[0].trade_date;
    const through = today();
    const exchange = [...trades].reverse().find(trade => ['BSE', 'NSE'].includes(trade.exchange))?.exchange ?? 'NSE';
    const listings = stockCatalog.filter(item => item.symbol === security);
    const dualListing = listings.some(nse => nse.exchange === 'NSE' &&
      listings.some(bse => bse.exchange === 'BSE' && bse.name === nse.name));
    let events = exchange === 'NSE' || dualListing ? await requestNseDividends(security, from, through) : null;
    if (events !== null) {
      source = 'nse';
    } else {
      try {
        events = await requestStockDividends(security, exchange, from, through);
      } catch (error) {
        if (!(error instanceof QuoteRateLimitError)) throw error;
        return json({ error: 'NSE dividend history was unavailable and Yahoo Finance rate limited the sync. Saved history is still available.' }, 429);
      }
      source = 'yahoo';
    }
    if (events === null) return json({ error: 'Dividend history was unavailable from NSE and Yahoo Finance. Saved history is still available.' }, 502);
    await db.prepare(`INSERT INTO stock_dividend_events (security, ex_date, amount_micros)
      SELECT ?, json_extract(value, '$.ex_date'), json_extract(value, '$.amount_micros') FROM json_each(?) WHERE 1
      ON CONFLICT(security, ex_date) DO UPDATE SET amount_micros = excluded.amount_micros`).bind(security, JSON.stringify(events)).run();
    await db.prepare(`INSERT INTO stock_dividend_sync (security, from_date, through_date) VALUES (?, ?, ?)
      ON CONFLICT(security) DO UPDATE SET from_date = MIN(from_date, excluded.from_date),
      through_date = MAX(through_date, excluded.through_date)`).bind(security, from, through).run();
  }
  const [{ results: events }, { results: [sync] }] = await Promise.all([
    db.prepare('SELECT ex_date, amount_micros FROM stock_dividend_events WHERE security = ?').bind(security).all(),
    db.prepare('SELECT from_date, through_date FROM stock_dividend_sync WHERE security = ?').bind(security).all(),
  ]);
  const history = dividendHistory(trades, events);
  return json({ history, sync: sync ?? null, ...(source && { source }) });
}

async function saveStockQuote(db, saved) {
  const { meta } = await db.prepare(`INSERT INTO stock_quotes (security, quote_date, price, previous_close, week_52_low, week_52_high)
      SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM stock_trades WHERE security = ?)
      ON CONFLICT(security) DO UPDATE SET quote_date = excluded.quote_date, price = excluded.price,
        previous_close = excluded.previous_close, week_52_low = excluded.week_52_low, week_52_high = excluded.week_52_high
      WHERE stock_quotes.quote_date <= excluded.quote_date`)
      .bind(saved.security, saved.quote_date, saved.price, saved.previous_close, saved.week_52_low, saved.week_52_high, saved.security).run();
  return meta.changes > 0;
}

async function stocksApi(request, db, pathname) {
  if (pathname === '/api/stocks/broker-accounts') {
    if (request.method === 'GET') {
      const { results } = await db.prepare('SELECT * FROM stock_broker_accounts ORDER BY broker, account_reference').all();
      return json(results);
    }
    if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
    if (request.headers.get('Origin') !== new URL(request.url).origin) return json({ error: 'Invalid request origin.' }, 403);
    const data = await readJson(request);
    if (data instanceof Response) return data;
    const broker = cleanText(data?.broker);
    const account = cleanText(data?.account_reference);
    if (!broker || broker.length > 100 || !account || account.length > 100) {
      return json({ error: 'Enter a broker and account reference up to 100 characters each.' }, 400);
    }
    await db.prepare('INSERT INTO stock_broker_accounts (broker, account_reference) VALUES (?, ?) ON CONFLICT DO NOTHING').bind(broker, account).run();
    const { results: [saved] } = await db.prepare('SELECT * FROM stock_broker_accounts WHERE broker = ? AND account_reference = ?').bind(broker, account).all();
    return json(saved, 201);
  }
  const tradeMatch = /^\/api\/stocks\/trades(?:\/([1-9]\d*))?$/.exec(pathname);
  const quote = pathname === '/api/stocks/quotes';
  const refreshQuote = pathname === '/api/stocks/quotes/refresh';
  const summary = pathname === '/api/stocks';
  if (!tradeMatch && !quote && !refreshQuote && !summary) return json({ error: 'Not found.' }, 404);
  if (summary && request.method === 'GET') {
    const [ledger, quotes, events, sync] = await Promise.all([
      db.prepare('SELECT * FROM stock_trades ORDER BY trade_date, id').all(),
      db.prepare('SELECT * FROM stock_quotes').all(),
      db.prepare('SELECT * FROM stock_dividend_events').all(),
      db.prepare('SELECT * FROM stock_dividend_sync').all(),
    ]);
    const details = stockLedger(ledger.results, quotes.results);
    const tradesByStock = Object.groupBy(ledger.results, row => row.security);
    const eventsByStock = Object.groupBy(events.results, row => row.security);
    const dividends = Object.fromEntries(sync.results.map(row => {
      const history = dividendHistory(tradesByStock[row.security] ?? [], eventsByStock[row.security] ?? []);
      return [row.security, history.reduce((total, event) => total + event.gross, 0)];
    }));
    return json({ ...details, dividends });
  }
  const id = tradeMatch?.[1] ? Number(tradeMatch[1]) : null;
  const method = request.method;
  if (!(refreshQuote && method === 'POST') && !(quote && method === 'PUT') && !(tradeMatch && (id ? ['PUT', 'DELETE'].includes(method) : method === 'POST'))) {
    return json({ error: 'Method not allowed.' }, 405);
  }
  if (request.headers.get('Origin') !== new URL(request.url).origin) return json({ error: 'Invalid request origin.' }, 403);
  const input = method === 'DELETE' ? {} : await readJson(request);
  if (input instanceof Response) return input;
  if (refreshQuote && Array.isArray(input?.securities)) {
    const securities = [...new Set(input.securities.map(securityKey))];
    if (!securities.length || securities.length > 100 || !securities.every(validSecurity)) {
      return json({ error: 'Enter up to 100 valid stock symbols.' }, 400);
    }
    const report = await requestNseClosingPrices();
    if (!report) return json({ error: 'The NSE closing report is unavailable. Saved prices are still shown.' }, 502);
    const { results: trades } = await db.prepare(`SELECT security, exchange FROM stock_trades
      ORDER BY exchange IN ('NSE', 'BSE') DESC, trade_date DESC, id DESC`).all();
    const exchanges = new Map();
    for (const trade of trades) {
      if (!exchanges.has(trade.security)) exchanges.set(trade.security, trade.exchange);
    }
    const quotes = [];
    for (const symbol of securities) {
      const price = report.get(symbol);
      if (!price || !exchanges.has(symbol) || exchanges.get(symbol) === 'BSE') continue;
      const saved = { ...price, week_52_low: null, week_52_high: null };
      if (await saveStockQuote(db, saved)) quotes.push(saved);
    }
    return json({ quotes });
  }
  const security = securityKey(input?.security);
  if (quote || refreshQuote) {
    if (!validSecurity(security)) return json({ error: 'Enter a valid stock symbol.' }, 400);
    let quoteData = input;
    if (refreshQuote) {
      const { results: [trade] } = await db.prepare(`SELECT exchange FROM stock_trades
        WHERE security = ? ORDER BY exchange IN ('NSE', 'BSE') DESC, trade_date DESC, id DESC LIMIT 1`).bind(security).all();
      if (!trade) return json({ error: 'No transactions were found for this stock.' }, 404);
      const exchange = trade.exchange === 'BSE' ? 'BSE' : 'NSE';
      try {
        quoteData = await requestStockQuote(security, exchange, fetch, { fallback: input.yahoo_only !== true });
      } catch (error) {
        if (error instanceof QuoteRateLimitError) return json({ error: error.message }, 429);
        throw error;
      }
      if (!quoteData) {
        return json({ error: 'Yahoo Finance did not return a quote for this stock.' }, 502);
      }
    }
    if (!validDate(quoteData?.quote_date) || quoteData.quote_date > today() || !integerBetween(quoteData.price, 1, 1_000_000_000)) {
      return json({ error: 'Enter a positive price and a quote date on or before today.' }, 400);
    }
    const saved = {
      security, quote_date: quoteData.quote_date, price: quoteData.price,
      previous_close: refreshQuote ? quoteData.previous_close : null,
      week_52_low: refreshQuote ? quoteData.week_52_low ?? null : null,
      week_52_high: refreshQuote ? quoteData.week_52_high ?? null : null,
    };
    const updated = await saveStockQuote(db, saved);
    return updated ? json({ ...saved, ...(quoteData.source === 'nse-close' && { source: 'nse-close' }) }) : json({ error: 'This stock has no trades or already has a newer quote.' }, 409);
  }

  let trade;
  if (method !== 'DELETE') {
    const { type, trade_date, quantity, price, total_charges, net_amount, split_from, split_to } = input ?? {};
    if (!validSecurity(security) || !tradeTypes.includes(type) || !validDate(trade_date) || trade_date > today()) {
      return json({ error: 'Enter a valid security, trade type, and date on or before today.' }, 400);
    }
    const cashTrade = type === 'buy' || type === 'sell';
    if (type === 'split' ? !integerBetween(split_from, 1, 1000) || !integerBetween(split_to, 1, 1000) || split_from === split_to : !integerBetween(quantity, 1, 1_000_000)) {
      return json({ error: 'Enter a positive whole-share quantity or a valid split ratio.' }, 400);
    }
    if (cashTrade && (!integerBetween(price, 1, 1_000_000_000) || !integerBetween(total_charges, 0, 1_000_000_000) ||
      !integerBetween(price * quantity, 1, 1_000_000_000_000) || !integerBetween(net_amount, type === 'buy' ? 1 : 0, 1_001_000_000_000))) {
      return json({ error: 'Enter a valid price, total charges, and net amount from your trade confirmation.' }, 400);
    }
    const accountId = input.broker_account_id ?? null;
    let broker = cleanText(input.broker);
    if (accountId !== null) {
      if (!integerBetween(accountId, 1, Number.MAX_SAFE_INTEGER)) return json({ error: 'Choose a valid broker account.' }, 400);
      const { results: [account] } = await db.prepare('SELECT broker FROM stock_broker_accounts WHERE id = ?').bind(accountId).all();
      if (!account) return json({ error: 'Broker account not found.' }, 400);
      broker = account.broker;
    }
    trade = {
      broker_account_id: accountId,
      security, trade_date, type, quantity: type === 'split' ? 0 : quantity,
      price: cashTrade ? price : 0, brokerage: 0, charges: 0,
      total_charges: cashTrade ? total_charges : 0, net_amount: cashTrade ? net_amount : 0,
      exchange: cleanText(input.exchange).toUpperCase(), broker, notes: cleanText(input.notes),
      split_from: type === 'split' ? split_from : 0, split_to: type === 'split' ? split_to : 0,
    };
    if (trade.exchange.length > 20 || trade.broker.length > 100 || trade.notes.length > 1000) {
      return json({ error: 'Exchange, broker, or notes exceed the allowed length.' }, 400);
    }
  }

  // Read the revision and its trades in one SQLite snapshot. A competing write
  // invalidates this snapshot before the mutation can commit.
  const { results } = await db.prepare(`SELECT r.revision, t.* FROM stock_ledger_revision r
    LEFT JOIN stock_trades t ON 1 = 1 WHERE r.id = 1`).all();
  const revision = results[0].revision;
  const current = results.filter(row => row.id !== null);
  if (id) {
    const existing = current.find(row => row.id === id);
    if (!existing) return json({ error: 'Trade not found.' }, 404);
    const version = parseRecordVersion(request);
    if (!version) return json({ error: 'Reload this transaction before making changes.' }, 428);
    if (existing.record_version !== version) return json({ error: 'This transaction changed. Reload and try again.' }, 412);
  }
  const candidate = current.filter(row => row.id !== id);
  if (trade) candidate.push({ ...trade, id: id ?? current.reduce((max, row) => Math.max(max, row.id), 0) + 1 });
  try {
    stockLedger(candidate);
  } catch (error) {
    if (!(error instanceof StockLedgerError)) throw error;
    return json({ error: error.message }, 400);
  }
  const values = trade ? stockFields.map(key => trade[key]) : [];
  const guard = 'EXISTS (SELECT 1 FROM stock_ledger_revision WHERE id = 1 AND revision = ?)';
  const conflict = () => json({ error: 'Stock transactions changed. Refresh and try again.' }, 409);
  if (method === 'POST') {
    const { results: [created] } = await db.prepare(`INSERT INTO stock_trades (${stockFields.join(', ')})
      SELECT ${stockFields.map(() => '?').join(', ')} WHERE ${guard} RETURNING id`).bind(...values, revision).all();
    return created ? json(created, 201) : conflict();
  }
  let statement;
  if (method === 'PUT') {
    statement = db.prepare(`UPDATE stock_trades SET record_version = record_version + 1, ${stockFields.map(key => key + ' = ?').join(', ')} WHERE id = ? AND ${guard}`).bind(...values, id, revision);
  } else {
    statement = db.prepare(`DELETE FROM stock_trades WHERE id = ? AND ${guard}`).bind(id, revision);
  }
  const { meta } = await statement.run();
  return meta.changes ? json({ id }) : conflict();
}

export async function portfolioApi(request, db) {
  const { pathname, origin, searchParams } = new URL(request.url);
  if (pathname === '/api/mutual-funds' || pathname.startsWith('/api/mutual-funds/')) return mutualFundApi(request, db, json, readJson);
  if (pathname === '/api/stocks/directory') {
    if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
    return json(await searchNseDirectory(searchParams.get('q') ?? ''));
  }
  if (pathname === '/api/stocks/dividends') return stockDividendsApi(request, db, new URL(request.url));
  if (pathname === '/api/stocks' || pathname.startsWith('/api/stocks/')) return stocksApi(request, db, pathname);
  if (pathname.startsWith('/api/deposits')) return depositsApi(request, db);
  if (!['/api/banks', '/api/bank-accounts', '/api/bank-balances'].includes(pathname)) return json({ error: 'Not found.' }, 404);
  if (request.method === 'GET') {
    const sql = {
      '/api/banks': 'SELECT name FROM banks ORDER BY name',
      '/api/bank-accounts': 'SELECT * FROM bank_accounts ORDER BY bank, account_number',
      '/api/bank-balances': `SELECT a.bank, a.account_number, a.currency, b.balance, b.update_date
        FROM bank_balances b JOIN bank_accounts a ON a.id = b.account_id
        WHERE b.id = (
          SELECT id FROM bank_balances WHERE account_id = a.id AND update_date <= ? ORDER BY update_date DESC, id DESC LIMIT 1
        ) ORDER BY a.bank, a.account_number`,
    };
    let statement = db.prepare(sql[pathname]);
    if (pathname === '/api/bank-balances') {
      const asOf = searchParams.get('as_of') ?? '9999-12-31';
      if (!validDate(asOf)) return json({ error: 'Enter a valid balance date.' }, 400);
      statement = statement.bind(asOf);
    }
    const { results } = await statement.all();
    return json(results);
  }
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  if (request.headers.get('Origin') !== origin) return json({ error: 'Invalid request origin.' }, 403);
  const data = await readJson(request);
  if (data instanceof Response) return data;
  const clean = value => typeof value === 'string' ? value.trim() : '';

  if (pathname === '/api/banks') {
    const name = clean(data?.name);
    if (!name || name.length > 100) return json({ error: 'Enter a bank name up to 100 characters.' }, 400);
    await db.prepare('INSERT INTO banks (name) VALUES (?) ON CONFLICT(name) DO NOTHING').bind(name).run();
    const { results: [bank] } = await db.prepare('SELECT name FROM banks WHERE name = ?').bind(name).all();
    return json(bank, 201);
  }

  if (pathname === '/api/bank-accounts') {
    const number = clean(data?.account_number);
    const type = clean(data?.account_type);
    if (!number || number.length > 255 || type.length > 255) return json({ error: 'Enter a valid account number and account type.' }, 400);
    const { results: [account] } = await db.prepare(`INSERT INTO bank_accounts (bank, account_number, account_type, currency)
      SELECT name, ?, ?, ? FROM banks WHERE name = ?
      ON CONFLICT(bank, account_number) DO NOTHING RETURNING *`).bind(number, type, INR, clean(data.bank)).all();
    return account ? json(account, 201) : json({ error: 'Choose an existing bank and a new account number.' }, 409);
  }

  const { update_date: date, balances } = data ?? {};
  if (!validDate(date) || !Array.isArray(balances) || balances.length < 1 || balances.length > 50 ||
    balances.some(row => !Number.isSafeInteger(row?.account_id) || row.account_id <= 0 ||
      !Number.isSafeInteger(row.balance) || row.balance < 0 || row.balance > 1_000_000_000_000) ||
    new Set(balances.map(row => row.account_id)).size !== balances.length) {
    return json({ error: 'Enter an update date and one valid balance per account (up to 50).' }, 400);
  }
  const { meta } = await db.prepare(`WITH requested AS (
    SELECT json_extract(value, '$.account_id') AS account_id, json_extract(value, '$.balance') AS balance FROM json_each(?)
  )
  INSERT INTO bank_balances (account_id, update_date, balance)
  SELECT account_id, ?, balance FROM requested
  WHERE NOT EXISTS (SELECT 1 FROM requested r LEFT JOIN bank_accounts a ON a.id = r.account_id WHERE a.id IS NULL)`)
    .bind(JSON.stringify(balances), date).run();
  return meta.changes === balances.length ? json({ saved: meta.changes }, 201) : json({ error: 'One or more accounts could not be found. No balances were saved.' }, 400);
}

function validate(input) {
  const { institution, principal, rate, opened, matures, payout, account_reference, notes } = input ?? {};
  const amount = value => Number.isSafeInteger(value) && value > 0 && value <= 1_000_000_000_000;
  if (typeof institution !== 'string' || !institution.trim() || institution.length > 100) return 'Enter an institution name up to 100 characters.';
  if (!amount(principal) || !amount(payout)) return 'Enter valid principal and maturity amounts.';
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return 'Enter an annual rate between 0 and 100%.';
  if (!validDate(opened) || !validDate(matures) || matures <= opened) return 'Maturity must be after the opening date.';
  if (typeof account_reference !== 'string' || !account_reference.trim() || account_reference.length > 100) return 'Enter an account reference up to 100 characters.';
  if (typeof notes !== 'string' || notes.length > 1000) return 'Keep notes under 1,000 characters.';
  return null;
}

export async function depositsApi(request, db) {
  const { pathname, origin } = new URL(request.url);
  const match = /^\/api\/deposits(?:\/([a-f0-9-]{36})(?:\/(mature|close))?)?$/.exec(pathname);
  if (!match) return json({ error: 'Not found.' }, 404);
  const [, id, action] = match;
  const { method } = request;
  if (method === 'GET' && !id) {
    const { results } = await db.prepare('SELECT * FROM deposits ORDER BY matures, id').all();
    return json(results);
  }
  if (!((method === 'POST' && !id) || (id && method === 'PUT') || (id && !action && method === 'DELETE'))) return json({ error: 'Method not allowed.' }, 405);
  if (request.headers.get('Origin') !== origin) return json({ error: 'Invalid request origin.' }, 403);
  const version = id ? parseRecordVersion(request) : null;
  const staleDeposit = () => json({ error: 'This deposit changed. Reload and try again.' }, 412);
  let deposit;
  if (id) {
    if (!version) return json({ error: 'Reload this deposit before making changes.' }, 428);
    const { results } = await db.prepare('SELECT opened, matures, matured, redeemed, record_version FROM deposits WHERE id = ?').bind(id).all();
    [deposit] = results;
    if (!deposit) return json({ error: 'Deposit not found.' }, 404);
    if (deposit.record_version !== version) return staleDeposit();
  }
  if (action) {
    if (deposit.matured || deposit.redeemed) return json({ error: 'This deposit is already archived.' }, 409);
    if (action === 'mature' && deposit.matures > today()) return json({ error: 'The maturity date has not arrived.' }, 400);
    const update = action === 'mature'
      ? db.prepare('UPDATE deposits SET matured = 1, record_version = record_version + 1 WHERE id = ? AND record_version = ?').bind(id, version)
      : db.prepare('UPDATE deposits SET redeemed = 1, interest_waived = ?, record_version = record_version + 1 WHERE id = ? AND record_version = ?').bind(Number(waivesInterest(deposit.opened)), id, version);
    const { meta } = await update.run();
    return meta.changes ? json({ id }) : staleDeposit();
  }
  if (method === 'DELETE') {
    const { meta } = await db.prepare('DELETE FROM deposits WHERE id = ? AND record_version = ?').bind(id, version).run();
    return meta.changes ? json({ id }) : staleDeposit();
  }
  const data = await readJson(request);
  if (data instanceof Response) return data;
  const error = validate(data);
  if (error) return json({ error }, 400);
  data.institution = data.institution.trim();
  data.account_reference = data.account_reference.trim();
  const values = fields.map(key => data[key]);
  if (id) {
    const { meta } = await db.prepare(`UPDATE deposits SET record_version = record_version + 1, ${fields.map(key => key + ' = ?').join(', ')} WHERE id = ? AND record_version = ?`).bind(...values, id, version).run();
    return meta.changes ? json({ id }) : staleDeposit();
  }
  const newId = crypto.randomUUID();
  await db.prepare(`INSERT INTO deposits (id, currency, ${fields.join(', ')}) VALUES (?, ?, ${fields.map(() => '?').join(', ')})`).bind(newId, INR, ...values).run();
  return json({ id: newId }, 201);
}

export default {
  async fetch(request, env) {
    if (!(await authorized(request, env))) return json({ error: 'Access sign-in required.' }, 401);
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) {
      try {
        return await portfolioApi(request, env.DB);
      } catch {
        console.error('Deposit API request failed', { method: request.method });
        return json({ error: 'Could not complete the request.' }, 500);
      }
    }
    const asset = ['/fixed-deposits', '/stocks', '/mutual-funds', '/income-tax', '/cash-flow'].includes(pathname) ? new Request(new URL('/', request.url), request) : request;
    const response = await env.ASSETS.fetch(asset);
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(response.body, { status: response.status, headers });
  }
};
