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

export async function portfolioApi(request, db) {
  const { pathname, origin, searchParams } = new URL(request.url);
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
  if (action) {
    const { results } = await db.prepare('SELECT opened, matures, matured, redeemed FROM deposits WHERE id = ?').bind(id).all();
    const [deposit] = results;
    if (!deposit) return json({ error: 'Deposit not found.' }, 404);
    if (deposit.matured || deposit.redeemed) return json({ error: 'This deposit is already archived.' }, 409);
    if (action === 'mature' && deposit.matures > today()) return json({ error: 'The maturity date has not arrived.' }, 400);
    const update = action === 'mature'
      ? db.prepare('UPDATE deposits SET matured = 1 WHERE id = ? AND matured = 0 AND redeemed = 0 AND matures = ?').bind(id, deposit.matures)
      : db.prepare('UPDATE deposits SET redeemed = 1, interest_waived = ? WHERE id = ? AND matured = 0 AND redeemed = 0 AND opened = ?').bind(Number(waivesInterest(deposit.opened)), id, deposit.opened);
    const { meta } = await update.run();
    return meta.changes ? json({ id }) : json({ error: 'The deposit changed. Reload and try again.' }, 409);
  }
  if (method === 'DELETE') {
    const { meta } = await db.prepare('DELETE FROM deposits WHERE id = ?').bind(id).run();
    return meta.changes ? json({ id }) : json({ error: 'Deposit not found.' }, 404);
  }
  const data = await readJson(request);
  if (data instanceof Response) return data;
  const error = validate(data);
  if (error) return json({ error }, 400);
  data.institution = data.institution.trim();
  data.account_reference = data.account_reference.trim();
  const values = fields.map(key => data[key]);
  if (id) {
    const { meta } = await db.prepare(`UPDATE deposits SET ${fields.map(key => key + ' = ?').join(', ')} WHERE id = ?`).bind(...values, id).run();
    return meta.changes ? json({ id }) : json({ error: 'Deposit not found.' }, 404);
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
    const asset = pathname === '/fixed-deposits' ? new Request(new URL('/', request.url), request) : request;
    const response = await env.ASSETS.fetch(asset);
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(response.body, { status: response.status, headers });
  }
};
