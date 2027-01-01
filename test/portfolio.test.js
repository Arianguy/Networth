import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { daysUntilMaturity, depositTerms, displayDate, minorUnits, parseDisplayDate, status, summarizeBankBalances, waivesInterest } from '../src/deposits.js';
import worker, { depositsApi, portfolioApi } from '../src/worker.js';

function migrate(sqlite, from = 1, through = Infinity) {
  const directory = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(directory).filter(name => /^\d+_.*\.sql$/.test(name)).sort()) {
    const number = Number(file.split('_')[0]);
    if (number >= from && number <= through) sqlite.exec(readFileSync(new URL(file, directory), 'utf8'));
  }
}

function databaseAdapter(sqlite) {
  return {
  prepare(sql) {
    const statement = sqlite.prepare(sql);
    const bind = (...args) => ({
      all: () => ({ results: statement.all(...args) }),
      run: () => ({ meta: statement.run(...args) }),
    });
    return { ...bind(), bind };
  },
};
}

test('deposit lifecycle with the D1 schema and validated writes', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(readFileSync(new URL('../migrations/0001_deposits.sql', import.meta.url), 'utf8'));
    sqlite.exec("INSERT INTO deposits VALUES ('legacy', 'Legacy Bank', 'AED', 1000, 3, '2024-01-01', '2025-01-01', NULL, 1, '')");
    sqlite.exec(readFileSync(new URL('../migrations/0002_banko_deposit_rules.sql', import.meta.url), 'utf8'));
    const legacy = sqlite.prepare("SELECT * FROM deposits WHERE id = 'legacy'").get();
    assert.equal(status(legacy), 'Closed');
    assert.equal(depositTerms(legacy).interest, null);
    sqlite.prepare("DELETE FROM deposits WHERE id = 'legacy'").run();
    migrate(sqlite, 3);
    const db = databaseAdapter(sqlite);
    const host = 'https://portfolio.example';
    function call(method = 'GET', suffix = '', data, origin = host, version) {
      const headers = { Origin: origin, 'Content-Type': 'application/json' };
      if (version != null) headers['If-Match'] = '"' + version + '"';
      return depositsApi(new Request(host + '/api/deposits' + suffix, { method, headers, body: data && JSON.stringify(data) }), db);
    }
    const record = {
      institution: 'Test Bank', currency: 'AED', principal: minorUnits('1250.75', 'AED'), rate: 4,
      opened: new Date().toISOString().slice(0, 10), matures: '2099-12-03', payout: 130078, account_reference: 'TEST-1234', notes: '',
    };
    assert.deepEqual(await (await call()).json(), []);
    assert.equal((await call('POST', '', record, 'https://other.example')).status, 403);
    assert.equal((await call('POST', '', { ...record, opened: '2026-02-30' })).status, 400);
    assert.equal((await call('POST', '', { ...record, principal: minorUnits('12.345', 'AED') })).status, 400);
    const created = await call('POST', '', record);
    assert.equal(created.status, 201);
    const { id } = await created.json();
    assert.deepEqual(await (await call()).json(), [{ id, ...record, currency: 'INR', redeemed: 0, matured: 0, interest_waived: 0, record_version: 1 }]);
    assert.equal((await call('DELETE', '/' + id)).status, 428);
    assert.equal((await call('PUT', '/' + id + '/mature', undefined, host, 1)).status, 400);
    assert.equal((await call('PUT', '/' + id + '/close', undefined, host, 1)).status, 200);
    const [closed] = await (await call()).json();
    assert.equal(status(closed), 'Closed');
    assert.equal(depositTerms(closed).interest, 0);
    assert.equal((await call('PUT', '/' + id + '/close', undefined, host, 2)).status, 409);
    const maturedResponse = await call('POST', '', { ...record, institution: 'SBI', opened: '2024-01-01', matures: '2025-01-01' });
    const { id: maturedId } = await maturedResponse.json();
    assert.equal((await call('PUT', '/' + maturedId + '/mature', undefined, host, 1)).status, 200);
    const [matured] = await (await call()).json();
    assert.equal(status(matured), 'Matured');
    assert.equal(matured.institution, 'SBI');
    assert.equal((await call('PUT', '/' + maturedId, { ...matured, institution: 'ICICI' }, host, 2)).status, 200);
    assert.equal((await (await call()).json()).find(row => row.id === maturedId).institution, 'ICICI');
    assert.deepEqual(depositTerms(matured), { days: 366, interest: 5003 });
    assert.equal((await call('DELETE', '/' + maturedId, undefined, host, 2)).status, 412);
    assert.equal((await call('DELETE', '/' + maturedId, undefined, host, 3)).status, 200);
    const history = sqlite.prepare('SELECT operation, previous_record FROM portfolio_change_history WHERE record_id = ? ORDER BY id').all(maturedId);
    assert.deepEqual(history.map(row => [row.operation, JSON.parse(row.previous_record).institution]), [
      ['update', 'SBI'], ['update', 'SBI'], ['delete', 'ICICI'],
    ]);
    assert.equal((await call('DELETE', '/' + id, undefined, host, 2)).status, 200);
    assert.equal((await call('DELETE', '/' + id, undefined, host, 2)).status, 404);
    assert.deepEqual(await (await call()).json(), []);
  } finally {
    sqlite.close();
  }
});

test('production Worker denies unauthenticated dashboard and API requests', async () => {
  for (const path of ['/', '/fixed-deposits', '/api/deposits']) {
    const response = await worker.fetch(new Request('https://portfolio.example' + path), {});
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
});

test('Banko early closure uses a ceiling of elapsed days and a 365-day threshold', () => {
  assert.equal(waivesInterest('2024-01-01', Date.parse('2024-12-30T00:00:00Z')), true);
  assert.equal(waivesInterest('2024-01-01', Date.parse('2024-12-30T00:00:01Z')), false);
});

test('banks, accounts, and dated balances persist with all-or-nothing batch updates', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    for (const file of ['0001_deposits.sql', '0002_banko_deposit_rules.sql', '0003_bank_balances.sql']) {
      sqlite.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
    }
    const db = databaseAdapter(sqlite);
    const base = 'https://portfolio.example';
    const send = (path, body) => portfolioApi(new Request(base + '/api/' + path, body ? {
      method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : undefined), db);
    assert.deepEqual(await (await send('banks', { name: ' Example Bank ' })).json(), { name: 'Example Bank' });
    assert.deepEqual(await (await send('banks', { name: 'example bank' })).json(), { name: 'Example Bank' });
    const createAccount = account_number => send('bank-accounts', {
      bank: 'Example Bank', account_number, account_type: 'Savings', currency: 'AED',
    });
    const firstResponse = await createAccount('00001234');
    assert.equal(firstResponse.status, 201);
    const account = await firstResponse.json();
    assert.equal(account.currency, 'INR');
    const second = await (await createAccount('00005678')).json();
    assert.equal((await createAccount('00001234')).status, 409);
    const save = (date, balances) => send('bank-balances', { update_date: date, balances });
    const first = { account_id: account.id, balance: 150050 };
    assert.equal((await save('2026-12-03', [first, { account_id: 99999, balance: 1 }])).status, 400);
    assert.deepEqual(await (await send('bank-balances')).json(), []);
    assert.deepEqual(await (await save('2026-12-03', [first, { account_id: second.id, balance: 0 }])).json(), { saved: 2 });
    assert.equal((await save('2026-12-03', [first, first])).status, 400);
    assert.equal((await save('2026-12-02', [{ ...first, balance: 100 }])).status, 201);
    const latest = await (await send('bank-balances')).json();
    assert.deepEqual(latest.map(row => row.balance), [150050, 0]);
    assert.equal(sqlite.prepare('SELECT count(*) AS total FROM bank_balances').get().total, 3);
    assert.equal((await save('2026-12-10', [{ ...first, balance: 800000 }])).status, 201);
    const asOf = await (await send('bank-balances?as_of=2026-12-03')).json();
    assert.deepEqual(asOf.map(row => row.balance), [150050, 0]);
    assert.equal((await send('bank-balances?as_of=2026-02-30')).status, 400);
    assert.equal((await save('2026-12-11', [{ ...first, balance: 10000 }])).status, 201);
    assert.equal((await save('2026-12-10', [{ account_id: second.id, balance: 5000 }])).status, 201);
    const accounts = await (await send('bank-balances')).json();
    assert.deepEqual([...summarizeBankBalances(accounts).values()], [{
      bank: account.bank, balance: 15000, earliestDate: '2026-12-10', latestDate: '2026-12-11',
    }]);

  } finally {
    sqlite.close();
  }
});

test('deposit term counts elapsed calendar days', () => {
  assert.deepEqual(depositTerms({
    opened: '2026-10-01', matures: '2027-09-30', principal: 10_000_000, payout: 10_750_000, currency: 'INR',
  }), { days: 364, interest: 750_000 });
});

test('days remaining counts calendar days and stops at zero on maturity', () => {
  assert.equal(daysUntilMaturity('2027-09-30', '2026-12-03'), 301);
  assert.equal(daysUntilMaturity('2027-09-30', '2027-09-29'), 1);
  assert.equal(daysUntilMaturity('2027-09-30', '2027-09-30'), 0);
  assert.equal(daysUntilMaturity('2027-09-30', '2027-10-01'), 0);
});

test('modal dates use day-first display and preserve ISO storage', () => {
  assert.equal(displayDate('2026-10-01'), '01/10/2026');
  assert.equal(parseDisplayDate('01/10/2026'), '2026-10-01');
  assert.equal(parseDisplayDate('30/09/2027'), '2027-09-30');
  assert.equal(parseDisplayDate('02/29/2028'), '');
  assert.equal(parseDisplayDate('29/02/2028'), '2028-02-29');
  assert.equal(parseDisplayDate('29/02/2027'), '');
});

test('stock API preserves FIFO sale allocations and rejects invalid historical changes', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    migrate(sqlite);
    const db = databaseAdapter(sqlite);
    const base = 'https://portfolio.example';
    const send = (path = '', method = 'GET', body, version) => portfolioApi(new Request(base + '/api/stocks' + path, {
      method, headers: { Origin: base, 'Content-Type': 'application/json', ...(version && { 'If-Match': '"' + version + '"' }) }, body: body ? JSON.stringify(body) : undefined,
    }), db);
    const first = { security: ' Testco ', trade_date: '2024-03-30', type: 'buy', quantity: 3, price: 10000, total_charges: 1, net_amount: 30001 };
    const created = await send('/trades', 'POST', first);
    assert.equal(created.status, 201);
    const { id: firstId } = await created.json();
    assert.equal((await send('/trades', 'POST', { ...first, trade_date: '2024-04-01', quantity: 2, price: 15000, total_charges: 0, net_amount: 30000 })).status, 201);
    assert.equal((await send('/trades', 'POST', { ...first, trade_date: '2024-03-29', type: 'sell' })).status, 400);
    const sale = { ...first, trade_date: '2025-03-31', type: 'sell', quantity: 4, price: 20000, total_charges: 3, net_amount: 79996 };
    assert.equal((await send('/trades', 'POST', sale)).status, 201);
    assert.equal((await send('/trades/' + firstId, 'DELETE', undefined, 1)).status, 400);
    assert.equal((await send('/trades/' + firstId, 'PUT', { ...first, quantity: 1 }, 1)).status, 400);
    assert.equal((await send('/trades/' + firstId, 'PUT', { ...first, notes: 'Corrected' }, 1)).status, 200);
    assert.equal((await send('/trades/' + firstId, 'DELETE', undefined, 1)).status, 412);
    assert.equal(JSON.parse(sqlite.prepare("SELECT previous_record FROM portfolio_change_history WHERE entity = 'stock_trades'").get().previous_record).notes, '');
    assert.equal((await send('/quotes', 'PUT', { security: 'TESTCO', quote_date: '2025-03-31', price: 16000 })).status, 200);
    const portfolio = await (await send()).json();
    assert.equal(portfolio.holdings[0].quantity, 1);
    assert.deepEqual(portfolio.holdings[0].lots.map(({ quantity, cost }) => ({ quantity, cost })), [{ quantity: 1, cost: 15000 }]);
    assert.equal(portfolio.holdings[0].cost, 15000);
    assert.equal(portfolio.holdings[0].averageBuyPrice, 15000);
    assert.equal(portfolio.holdings[0].unrealised, 1000);
    assert.equal(portfolio.sales[0].realised, 34995);
    assert.deepEqual(portfolio.sales[0].allocations.map(lot => [lot.acquisition_date, lot.quantity, lot.cost]), [
      ['2024-03-30', 3, 30001], ['2024-04-01', 1, 15000],
    ]);
    assert.equal(portfolio.sales[0].allocations.reduce((sum, lot) => sum + lot.proceeds, 0), 79996);
    assert.equal(portfolio.sales[0].allocations.reduce((sum, lot) => sum + lot.total_charges, 0), 3);
    assert.equal((await send('/trades', 'POST', { ...sale, trade_date: '2025-04-01', quantity: 1, price: 10000, net_amount: 9997 })).status, 201);
    const closed = await (await send()).json();
    assert.deepEqual(closed.holdings, []);
    assert.equal(closed.sales[0].realised, -5003);
    assert.equal(closed.sales.length, 2);
    const firstBroker = await (await send('/broker-accounts', 'POST', { broker: 'Broker A', account_reference: 'Main' })).json();
    const secondBroker = await (await send('/broker-accounts', 'POST', { broker: 'Broker A', account_reference: 'Second' })).json();
    assert.notEqual(firstBroker.id, secondBroker.id);
    assert.equal((await (await send('/broker-accounts')).json()).length, 2);
    assert.equal((await send('/trades', 'POST', { ...first, security: 'ACCT', broker_account_id: firstBroker.id })).status, 201);
    assert.equal((await send('/trades', 'POST', { ...sale, security: 'ACCT', quantity: 1, broker_account_id: secondBroker.id })).status, 400);
  } finally {
    sqlite.close();
  }
});

test('stock splits preserve acquisition dates and cost across partial sales and bonus shares', async () => {
  const { stockLedger } = await import('../src/stocks.js');
  const buy = { id: 1, security: 'EXAMPLE', trade_date: '2024-01-01', type: 'buy', quantity: 3, price: 100, brokerage: 1, charges: 0 };
  const firstSale = { ...buy, id: 2, type: 'sell', quantity: 1, brokerage: 0 };
  const split = { ...buy, id: 3, type: 'split', split_from: 1, split_to: 2 };
  const bonus = { ...buy, id: 4, type: 'bonus', quantity: 2, price: 0, brokerage: 0 };
  const finalSale = { ...firstSale, id: 5, quantity: 5 };
  const ledger = stockLedger([finalSale, split, firstSale, bonus, buy]);
  assert.equal(ledger.holdings[0].quantity, 1);
  assert.equal(ledger.holdings[0].cost, 0);
  assert.deepEqual(ledger.sales[0].allocations.map(lot => [lot.acquisition_id, lot.quantity, lot.cost]), [[1, 4, 201], [4, 1, 0]]);
  assert.equal(ledger.sales[1].cost + ledger.sales[0].cost, 301);
  assert.throws(() => stockLedger([buy, { ...split, split_from: 2, split_to: 1 }]), /whole shares/);
});

test('trade email amounts accept INR and grouping without changing the paise', async () => {
  const { tradeEmailAmount } = await import('../src/stocks.js');
  assert.equal(tradeEmailAmount('₹1,62,500.73'), 16250073);
  assert.equal(tradeEmailAmount('INR 162,500.73'), 16250073);
  assert.equal(tradeEmailAmount('0'), 0);
  assert.ok(Number.isNaN(tradeEmailAmount('12,50.00')));
});

test('NSE directory lookup matches symbol, company name and ISIN', async () => {
  const { parseNseDirectory, matchStockDirectory } = await import('../src/stock-directory.js');
  const entries = parseNseDirectory([
    '\uFEFFSYMBOL, NAME OF COMPANY, SERIES, ISIN NUMBER',
    'VISHNUINFR,Vishnusurya Projects and Infra Limited,EQ,INE0PQ001012',
    'VISL,Vedanta Iron and Steel Limited,EQ,INE0YWD01012',
    'VISL,Vedanta Iron and Steel Limited,BE,INE0YWD01012',
    'EXAMPLE,"Example, Industries Limited",EQ,SAMPLEISIN',
  ].join('\r\n'));
  assert.equal(entries.length, 3);
  assert.equal(matchStockDirectory(entries, 'visl')[0].symbol, 'VISL');
  assert.equal(matchStockDirectory(entries, 'vedanta iron')[0].exchange, 'NSE');
  assert.equal(matchStockDirectory(entries, 'sampleisin')[0].name, 'Example, Industries Limited');
  assert.deepEqual(matchStockDirectory(entries, 'v'), []);
  assert.throws(() => parseNseDirectory('<html>Temporarily unavailable</html>'), /format changed/);
});

test('refreshing a stock quote stores the provider price and trading date', async t => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(readFileSync(new URL('../migrations/0004_stock_ledger.sql', import.meta.url), 'utf8'));
    sqlite.exec(readFileSync(new URL('../migrations/0005_stock_trade_confirmations.sql', import.meta.url), 'utf8'));
    sqlite.exec(readFileSync(new URL('../migrations/0006_stock_broker_accounts.sql', import.meta.url), 'utf8'));
    sqlite.exec(readFileSync(new URL('../migrations/0007_stock_quote_details.sql', import.meta.url), 'utf8'));
    sqlite.exec(readFileSync(new URL('../migrations/0008_stock_dividends.sql', import.meta.url), 'utf8'));
    const db = databaseAdapter(sqlite);
    const base = 'https://portfolio.example';
    const request = (path, method = 'GET', body) => portfolioApi(new Request(base + '/api/stocks' + path, {
      method, headers: { Origin: base, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    }), db);
    const trade = { security: 'BANKBARODA', exchange: 'NSE', trade_date: '2024-01-01', type: 'buy', quantity: 2, price: 10000, total_charges: 0, net_amount: 20000 };
    assert.equal((await request('/trades', 'POST', trade)).status, 201);
    const upstream = t.mock.method(globalThis, 'fetch', async url => {
      assert.equal(url, 'https://query1.finance.yahoo.com/v8/finance/chart/BANKBARODA.NS');
      return Response.json({ chart: { result: [{ meta: {
        symbol: 'BANKBARODA.NS', currency: 'INR', regularMarketPrice: 254.45,
        previousClose: 250, fiftyTwoWeekLow: 201.15, fiftyTwoWeekHigh: 290,
        regularMarketTime: Date.parse('2025-11-19T22:00:00Z') / 1000,
      } }] } });
    });
    const response = await request('/quotes/refresh', 'POST', { security: 'BANKBARODA' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { security: 'BANKBARODA', quote_date: '2025-11-20', price: 25445, previous_close: 25000, week_52_low: 20115, week_52_high: 29000 });
    assert.equal(upstream.mock.callCount(), 1);
    const { holdings: [holding] } = await (await request('')).json();
    assert.equal(holding.value, 50890);
    assert.equal(holding.unrealised, 30890);
    upstream.mock.mockImplementation(async () => new Response(null, { status: 503 }));
    assert.equal((await request('/quotes/refresh', 'POST', { security: 'BANKBARODA' })).status, 502);
    assert.equal((await (await request('')).json()).holdings[0].quote.price, 25445);
    upstream.mock.mockImplementation(async () => new Response(null, { status: 429 }));
    const calls = upstream.mock.callCount();
    assert.equal((await request('/quotes/refresh', 'POST', { security: 'BANKBARODA' })).status, 429);
    assert.equal(upstream.mock.callCount() - calls, 2);
    assert.equal((await (await request('')).json()).holdings[0].quote.price, 25445);

    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-17T16:00:00Z') });
    upstream.mock.mockImplementation(async url => {
      if (url.startsWith('https://query1.finance.yahoo.com/')) return new Response(null, { status: 429 });
      assert.equal(url, 'https://archives.nseindia.com/products/content/sec_bhavdata_full_17122026.csv');
      return new Response('SYMBOL, SERIES, DATE1, PREV_CLOSE, CLOSE_PRICE\nBANKBARODA, EQ, 17-Dec-2026, 251.00, 255.75\n');
    });
    const fallback = await request('/quotes/refresh', 'POST', { security: 'BANKBARODA' });
    assert.equal(fallback.status, 200);
    assert.deepEqual(await fallback.json(), {
      security: 'BANKBARODA', quote_date: '2026-12-17', price: 25575, previous_close: 25100,
      week_52_low: null, week_52_high: null, source: 'nse-close',
    });
    assert.equal((await (await request('')).json()).holdings[0].quote.price, 25575);
    assert.equal((await request('/trades', 'POST', { ...trade, security: 'ADANIPOWER' })).status, 201);
    upstream.mock.mockImplementation(async url => {
      assert.match(url, /^https:\/\/archives\.nseindia\.com\//);
      return new Response('SYMBOL, SERIES, DATE1, PREV_CLOSE, CLOSE_PRICE\nBANKBARODA, EQ, 17-Dec-2026, 251, 256\nADANIPOWER, EQ, 17-Dec-2026, 190, 186\n');
    });
    const beforeBatch = upstream.mock.callCount();
    const batch = await request('/quotes/refresh', 'POST', { securities: ['BANKBARODA', 'MISSING', 'ADANIPOWER'] });
    assert.equal(batch.status, 200);
    assert.deepEqual((await batch.json()).quotes.map(quote => quote.security), ['BANKBARODA', 'ADANIPOWER']);
    assert.equal(upstream.mock.callCount() - beforeBatch, 1);

  } finally {
    sqlite.close();
  }
});

test('average buy price uses recorded execution prices while FIFO cost uses net paid', async () => {
  const { stockLedger } = await import('../src/stocks.js');
  const buy = { id: 1, security: 'EXAMPLE', trade_date: '2024-01-01', type: 'buy', quantity: 105, price: 18960, net_amount: 910350, brokerage: 0, charges: 0 };
  const [holding] = stockLedger([buy]).holdings;
  assert.equal(holding.averageBuyPrice, 18960);
  assert.equal(holding.cost, 910350);
});

test('dividend sync stores ex-dates once and estimates entitlement across buys and sells', async t => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    for (const file of ['0004_stock_ledger.sql', '0005_stock_trade_confirmations.sql', '0006_stock_broker_accounts.sql', '0007_stock_quote_details.sql', '0008_stock_dividends.sql']) {
      sqlite.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
    }
    const db = databaseAdapter(sqlite);
    const base = 'https://portfolio.example';
    const send = (path, method = 'GET', body) => portfolioApi(new Request(base + '/api/stocks' + path, {
      method, headers: { Origin: base, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    }), db);
    const buy = { security: 'EXAMPLE', exchange: 'NSE', trade_date: '2024-01-01', type: 'buy',
      quantity: 10, price: 10000, total_charges: 0, net_amount: 100000 };
    assert.equal((await send('/trades', 'POST', buy)).status, 201);
    assert.equal((await send('/trades', 'POST', { ...buy, trade_date: '2024-03-01', quantity: 2, net_amount: 20000 })).status, 201);
    assert.equal((await send('/trades', 'POST', { ...buy, trade_date: '2024-04-01', type: 'sell', quantity: 4, net_amount: 40000 })).status, 201);
    assert.equal((await send('/trades', 'POST', { ...buy, trade_date: '2024-07-01', type: 'sell', quantity: 8, net_amount: 80000 })).status, 201);

    const upstream = t.mock.method(globalThis, 'fetch', async url => {
      if (url.hostname === 'www.nseindia.com') return new Response(null, { status: 503 });
      assert.equal(url.searchParams.get('events'), 'div');
      assert.equal(url.pathname.endsWith('/EXAMPLE.NS'), true);
      const dates = ['2024-03-01', '2024-04-01', '2024-06-01', '2024-08-01'];
      const dividends = Object.fromEntries(dates.map(day => [day, { date: Date.parse(day) / 1000, amount: 1.25 }]));
      return Response.json({ chart: { result: [{ meta: { symbol: 'EXAMPLE.NS', currency: 'INR' }, events: { dividends } }] } });
    });
    const path = '/dividends?security=EXAMPLE';
    const firstSync = await send(path, 'POST');
    assert.equal(firstSync.status, 200);
    assert.equal((await firstSync.json()).source, 'yahoo');
    assert.deepEqual(upstream.mock.calls.slice(0, 2).map(call => call.arguments[0].hostname),
      ['www.nseindia.com', 'query1.finance.yahoo.com']);
    assert.equal((await send(path, 'POST')).status, 200);
    const { history } = await (await send(path)).json();
    assert.deepEqual(history.map(row => [row.ex_date, row.shares, row.gross]), [
      ['2024-06-01', 8, 1000], ['2024-04-01', 12, 1500], ['2024-03-01', 10, 1250],
    ]);
    const portfolio = await (await send('')).json();
    assert.equal(portfolio.dividends.EXAMPLE, 3750);
    assert.deepEqual(portfolio.holdings, []);
    assert.deepEqual(portfolio.sales[0].allocations.map(lot => lot.quantity), [6, 2]);
    assert.equal(sqlite.prepare('SELECT count(*) AS count FROM stock_dividend_events').get().count, 4);
    upstream.mock.mockImplementation(async () => new Response(null, { status: 429 }));
    assert.equal((await send(path, 'POST')).status, 429);
    assert.equal((await (await send(path)).json()).history.length, 3);

    upstream.mock.mockImplementation(async url => {
      if (url.hostname === 'query1.finance.yahoo.com') return new Response(null, { status: 429 });
      assert.equal(url.hostname, 'www.nseindia.com');
      assert.equal(url.searchParams.get('symbol'), 'EXAMPLE');
      assert.equal(url.searchParams.get('from_date'), '01-01-2024');
      return Response.json([
        { symbol: 'EXAMPLE', exDate: '01-Apr-2024', subject: 'Interim Dividend - Rs 1.25/- Per Share' },
        { symbol: 'EXAMPLE', exDate: '15-Jun-2024', subject: 'Dividend - Rs 2.50 Per Share' },
        { symbol: 'EXAMPLE', exDate: '15-Jun-2024', subject: 'Dividend - Rs 2.50 Per Share' },
      ]);
    });
    const fallback = await send(path, 'POST');
    assert.equal(fallback.status, 200);
    assert.equal(upstream.mock.calls.at(-1).arguments[0].hostname, 'www.nseindia.com');
    const synced = await fallback.json();
    assert.equal(synced.source, 'nse');
    assert.deepEqual(synced.history.find(row => row.ex_date === '2024-06-15'), {
      ex_date: '2024-06-15', amount_micros: 2_500_000, shares: 8, gross: 2_000,
    });
    assert.equal(synced.history.length, 4);

    upstream.mock.mockImplementation(async url => url.hostname === 'query1.finance.yahoo.com'
      ? new Response(null, { status: 429 })
      : Response.json([{ symbol: 'EXAMPLE', exDate: '15-Jun-2024', subject: 'Dividend - 25%' }]));
    assert.equal((await send(path, 'POST')).status, 429);
    assert.deepEqual((await (await send(path)).json()).history, synced.history);
  } finally {
    sqlite.close();
  }
});

test('mutual fund API matches fractional FIFO redemptions and prevents invalid history edits', async t => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    migrate(sqlite);
    const db = databaseAdapter(sqlite);
    const host = 'https://portfolio.example';
    const send = (path = '', method = 'GET', body, version) => portfolioApi(new Request(host + '/api/mutual-funds' + path, {
      method, headers: { Origin: host, 'Content-Type': 'application/json', ...(version && { 'If-Match': '"' + version + '"' }) }, body: body && JSON.stringify(body),
    }), db);
    const scheme_code = '123456';
    assert.equal((await send('/schemes', 'POST', { scheme_code, scheme_name: 'Test scheme', nav: '160.123456', nav_date: '2025-05-01' })).status, 201);
    const buy = { scheme_code, type: 'sip', folio: 'A', trade_date: '2025-01-01', units: '2.125', nav: '100', amount: '212.50', net_amount: '212.50' };
    const purchase = await send('/transactions', 'POST', buy);
    assert.equal(purchase.status, 201);
    const { id } = await purchase.json();
    assert.equal((await send('/transactions', 'POST', { ...buy, type: 'dividend_reinvestment', trade_date: '2025-02-01', units: '1.25', net_amount: '150.00' })).status, 201);
    const sell = { ...buy, type: 'redemption', trade_date: '2025-03-01', units: '2.625', nav: '150', amount: '393.75', net_amount: '390.00' };
    const redemption = await send('/transactions', 'POST', sell);
    assert.equal(redemption.status, 201);
    assert.equal((await send('/transactions/' + id, 'DELETE', undefined, 1)).status, 409);
    assert.equal((await send('/transactions/' + id, 'PUT', { ...buy, trade_date: '2025-04-01' }, 1)).status, 409);
    assert.equal((await send('/transactions', 'POST', { ...sell, units: '0.750001' })).status, 409);
    const { holdings: [holding], sales: [sale] } = await (await send()).json();
    assert.equal(holding.units, 750000);
    assert.equal(holding.cost, 9000);
    assert.equal(holding.value, 12009);
    assert.equal(sale.cost, 27250);
    assert.equal(sale.realised, 11750);
    assert.deepEqual(sale.allocations.map(lot => [lot.acquired, lot.units, lot.cost]),
      [['2025-01-01', 2125000, 21250], ['2025-02-01', 500000, 6000]]);
    assert.equal(sale.allocations.reduce((sum, lot) => sum + lot.proceeds, 0), 39000);
    assert.equal((await send('/transactions', 'POST', { ...buy, folio: 'B' })).status, 201);
    assert.equal((await send('/transactions', 'POST', { ...sell, units: '1.000000' })).status, 409);
    assert.equal((await send('/transactions', 'POST', { ...sell, folio: 'B', units: '1.000000' })).status, 201);
    const folioSale = (await (await send()).json()).sales.find(row => row.folio === 'B');
    assert.equal(folioSale.allocations[0].folio, 'B');
    assert.equal(folioSale.allocations[0].cost, 10000);
    assert.equal((await send('/transactions/' + sale.id, 'PUT', { ...sell, notes: 'Verified' }, 1)).status, 200);
    assert.equal((await send('/transactions/' + sale.id, 'DELETE', undefined, 1)).status, 412);
    assert.equal((await send('/transactions/' + sale.id, 'DELETE', undefined, 2)).status, 200);
    const history = sqlite.prepare("SELECT operation, previous_record FROM portfolio_change_history WHERE entity = 'mutual_fund_transactions' ORDER BY id").all();
    assert.deepEqual(history.map(row => [row.operation, JSON.parse(row.previous_record).notes]), [['update', ''], ['delete', 'Verified']]);
    const closedCode = '123457';
    assert.equal((await send('/schemes', 'POST', { scheme_code: closedCode, scheme_name: 'Fully redeemed scheme' })).status, 201);
    assert.equal((await send('/transactions', 'POST', { ...buy, scheme_code: closedCode })).status, 201);
    assert.equal((await send('/transactions', 'POST', { ...sell, scheme_code: closedCode, units: buy.units })).status, 201);
    t.mock.method(globalThis, 'fetch', async () => new Response(
      '123457;-;-;Fully redeemed scheme;170;02-May-2025\n123456;-;-;Test scheme;170;02-May-2025\n',
    ));
    assert.deepEqual(await (await send('/sync-navs', 'POST')).json(), { updated: 1, total: 1 });
    const refreshed = await (await send()).json();
    assert.equal(refreshed.funds.find(row => row.scheme_code === closedCode).nav, null);
    assert.equal(refreshed.holdings[0].fund.nav, 170000000);
    assert.equal(refreshed.sales.find(row => row.scheme_code === closedCode).realised, 17750);
  } finally { sqlite.close(); }
});

test('AMFI directory handles plan and option columns and older NAV reports', async t => {
  const { amfiSchemes } = await import('../src/amfi.js');
  t.mock.method(globalThis, 'fetch', async () => new Response([
    'Open Ended Schemes(Equity Scheme - Index Funds)',
    'Example Mutual Fund',
    '123456;INF000000001;-;Example Index Fund;Direct Plan;Growth Option;123.4567;01-May-2025',
    '123457;INF000000002;-;Example Legacy Fund;12.34;02-May-2025',
  ].join('\r\n')));
  const [direct, legacy] = await amfiSchemes(() => true);
  assert.equal(direct.scheme_name, 'Example Index Fund · Direct Plan · Growth Option');
  assert.equal(direct.nav, 123456700);
  assert.equal(direct.nav_date, '2025-05-01');
  assert.equal(direct.category, 'Equity Scheme');
  assert.equal(legacy.nav, 12340000);
});

test('folio migration preserves and flags legacy cross-folio sales until corrected', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    migrate(sqlite, 1, 9);
    sqlite.exec(`
      INSERT INTO mutual_funds (scheme_code, scheme_name, fund_house, category, sub_category)
      VALUES ('123456', 'Legacy scheme', '', '', '');
      INSERT INTO mutual_fund_transactions
      (scheme_code, trade_date, type, units, nav, amount, stamp_duty, charges, gst, net_amount, folio, order_id, notes)
      VALUES ('123456', '2025-01-01', 'buy', 1000000, 1000000, 100, 0, 0, 0, 100, 'A', '', ''),
      ('123456', '2025-02-01', 'redemption', 500000, 2000000, 100, 0, 0, 0, 100, 'B', '', '');
    `);
    migrate(sqlite, 10);
    const host = 'https://portfolio.example';
    const base = host + '/api/mutual-funds';
    const db = databaseAdapter(sqlite);
    const read = async () => (await portfolioApi(new Request(base), db)).json();
    const before = await read();
    assert.equal(before.trades.length, 2);
    assert.deepEqual(before.issues, [{ scheme_code: '123456', folio: 'B' }]);
    assert.deepEqual(before.sales, []);

    const corrected = await portfolioApi(new Request(base + '/transactions/2', {
      method: 'PUT',
      headers: { Origin: host, 'Content-Type': 'application/json', 'If-Match': '"1"' },
      body: JSON.stringify({ scheme_code: '123456', trade_date: '2025-02-01', type: 'redemption', units: '0.5', nav: '2', amount: '1', net_amount: '1', folio: 'A' }),
    }), db);
    assert.equal(corrected.status, 200);
    const after = await read();
    assert.deepEqual(after.issues, []);
    assert.equal(after.sales[0].allocations[0].acquisition_id, 1);
    assert.equal(after.sales[0].realised, 50);
  } finally { sqlite.close(); }
});
