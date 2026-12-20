import { parseRecordVersion } from './record-version.js';
import { amfiSchemes } from './amfi.js';
import { today, validDate } from './deposits.js';
import { fundDecimal, fundTradeTypes, mutualFundPortfolio } from './mutual-funds.js';

const base = '/api/mutual-funds';
const fields = ['scheme_code', 'trade_date', 'type', 'units', 'nav', 'amount', 'stamp_duty', 'charges', 'gst', 'net_amount', 'folio', 'order_id', 'notes'];
const text = value => typeof value === 'string' ? value.trim() : '';
const like = (scheme, query) => [scheme.scheme_code, scheme.scheme_name, scheme.isin, scheme.reinvestment_isin]
  .some(value => value?.toLowerCase().includes(query));
const schemeCode = value => /^[a-z0-9-]{1,50}$/i.test(value);

export async function mutualFundApi(request, db, json, readJson) {
  const { pathname, searchParams, origin } = new URL(request.url);
  const { method } = request;
  const error = (message, status = 400) => json({ error: message }, status);
  const funds = async () => (await db.prepare('SELECT * FROM mutual_funds ORDER BY scheme_name').all()).results;
  if (method === 'GET' && pathname === base) {
    const [schemes, { results: trades }] = await Promise.all([
      funds(), db.prepare('SELECT * FROM mutual_fund_transactions ORDER BY trade_date DESC, id DESC').all(),
    ]);
    return json(mutualFundPortfolio(schemes, trades));
  }
  if (method === 'GET' && pathname === base + '/directory') {
    const query = text(searchParams.get('q')).toLowerCase();
    if (query.length < 2 || query.length > 100) return json({ schemes: [], offline: false });
    const saved = (await funds()).filter(scheme => like(scheme, query));
    try {
      const listed = await amfiSchemes(scheme => like(scheme, query), 20);
      const unique = new Map([...listed, ...saved].map(scheme => [scheme.scheme_code, scheme]));
      return json({ schemes: [...unique.values()].slice(0, 20), offline: false });
    } catch {
      return json({ schemes: saved.slice(0, 20), offline: true });
    }
  }
  const match = pathname.match(/^\/api\/mutual-funds\/transactions(?:\/(\d+))?$/);
  const id = match?.[1] ? Number(match[1]) : null;
  const addFund = pathname === base + '/schemes';
  const sync = pathname === base + '/sync-navs';
  if (!match && !addFund && !sync) return error('Not found.', 404);
  if (!(id ? ['PUT', 'DELETE'].includes(method) : method === 'POST')) return error('Method not allowed.', 405);
  if (request.headers.get('Origin') !== origin) return error('Invalid request origin.', 403);
  if (sync) {
    const openSchemes = `SELECT trades.scheme_code FROM mutual_fund_transactions trades
      JOIN (
        SELECT scheme_code, folio_key FROM mutual_fund_unit_balances
        GROUP BY scheme_code, folio_key HAVING MIN(units) >= 0
      ) valid ON valid.scheme_code = trades.scheme_code AND valid.folio_key = trim(trades.folio)
      GROUP BY trades.scheme_code
      HAVING SUM(CASE WHEN trades.type IN ('sell','redemption') THEN -trades.units ELSE trades.units END) > 0`;
    const { results } = await db.prepare(openSchemes).all();
    const codes = new Set(results.map(row => row.scheme_code));
    if (!codes.size) return json({ updated: 0, total: 0 });
    let listed;
    try {
      listed = await amfiSchemes(scheme => codes.has(scheme.scheme_code) && scheme.nav_date <= today() && scheme.nav != null, codes.size);
    } catch {
      return error('AMFI NAV report is unavailable. Your saved NAVs are still available.', 502);
    }
    let updated = 0;
    for (const scheme of listed) {
      const { meta } = await db.prepare(`UPDATE mutual_funds SET nav = ?, nav_date = ?
        WHERE scheme_code = ? AND (nav_date IS NULL OR nav_date <= ?)
          AND scheme_code IN (${openSchemes})`)
        .bind(scheme.nav, scheme.nav_date, scheme.scheme_code, scheme.nav_date).run();
      updated += meta.changes;
    }
    return json({ updated, total: codes.size });
  }
  const input = method === 'DELETE' ? {} : await readJson(request);
  if (input instanceof Response) return input;
  if (addFund) {
    const code = text(input?.scheme_code);
    const name = text(input?.scheme_name);
    const details = [input?.fund_house, input?.category, input?.sub_category].map(text);
    const nav = input?.nav == null || input.nav === '' ? null : fundDecimal(input.nav, 6);
    const date = text(input?.nav_date);
    if (!schemeCode(code) || !name || name.length > 255 || details.some(value => value.length > 255)) {
      return error('Enter a scheme code and name. Keep each description under 256 characters.');
    }
    if ((input?.nav && !(nav > 0)) || (date && nav == null) || (nav != null && (!(nav > 0) || !validDate(date) || date > today()))) {
      return error('Enter a positive NAV and a date on or before today, or leave both empty.');
    }
    const { meta } = await db.prepare(`INSERT INTO mutual_funds (scheme_code, scheme_name, fund_house, category, sub_category, nav, nav_date)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(scheme_code) DO NOTHING`).bind(code, name, ...details, nav, nav == null ? null : date).run();
    return meta.changes ? json({ scheme_code: code }, 201) : error('This scheme code is already saved.', 409);
  }
  const version = id ? parseRecordVersion(request) : null;
  if (id && !version) return error('Reload this transaction before making changes.', 428);
  let statement;
  if (method === 'DELETE') {
    statement = db.prepare('DELETE FROM mutual_fund_transactions WHERE id = ? AND record_version = ?').bind(id, version);
  } else {
    const { scheme_code, trade_date, type } = input ?? {};
    const record = { scheme_code, trade_date, type };
    if (typeof scheme_code !== 'string' || !schemeCode(scheme_code) || !validDate(trade_date) || trade_date > today() || !fundTradeTypes.includes(type)) {
      return error('Choose a scheme, transaction type and date on or before today.');
    }
    for (const key of ['units', 'nav', 'amount', 'stamp_duty', 'charges', 'gst', 'net_amount']) {
      const optional = ['stamp_duty', 'charges', 'gst'].includes(key);
      const value = fundDecimal(optional && !input[key] ? '0' : input[key], key === 'units' || key === 'nav' ? 6 : 2);
      if (value == null || value < (optional ? 0 : 1) || value > 1_000_000_000_000) return error('Enter valid units, NAV and statement amounts.');
      record[key] = value;
    }
    for (const key of ['folio', 'order_id', 'notes']) {
      record[key] = text(input[key]);
      if (record[key].length > (key === 'notes' ? 1000 : 255)) return error('Folio, order ID or notes are too long.');
    }
    const { results } = await db.prepare('SELECT scheme_code FROM mutual_funds WHERE scheme_code = ?').bind(scheme_code).all();
    if (!results.length) return error('Save the scheme before recording a transaction.');
    const values = fields.map(key => record[key]);
    statement = id
      ? db.prepare(`UPDATE mutual_fund_transactions SET record_version = record_version + 1, ${fields.map(key => key + ' = ?').join(', ')} WHERE id = ? AND record_version = ?`).bind(...values, id, version)
      : db.prepare(`INSERT INTO mutual_fund_transactions (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`).bind(...values);
  }
  try {
    const { meta } = await statement.run();
    if (!meta.changes) {
      const { results } = await db.prepare('SELECT id FROM mutual_fund_transactions WHERE id = ?').bind(id).all();
      return results.length ? error('This transaction changed. Reload and try again.', 412) : error('Transaction not found.', 404);
    }
    return json({ id: id ?? (meta.last_row_id ?? Number(meta.lastInsertRowid)) }, id ? 200 : 201);
  } catch (cause) {
    if (String(cause?.message).includes('insufficient mutual fund units')) {
      return error('This change leaves a sale or redemption without enough units in its folio on the transaction date.', 409);
    }
    throw cause;
  }
}
