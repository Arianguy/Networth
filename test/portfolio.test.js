import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { daysUntilMaturity, depositTerms, displayDate, minorUnits, parseDisplayDate, status, waivesInterest } from '../src/deposits.js';
import worker, { depositsApi, portfolioApi } from '../src/worker.js';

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
    const db = databaseAdapter(sqlite);
    const host = 'https://portfolio.example';
    function call(method = 'GET', suffix = '', data, origin = host) {
      const headers = { Origin: origin, 'Content-Type': 'application/json' };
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
    assert.deepEqual(await (await call()).json(), [{ id, ...record, currency: 'INR', redeemed: 0, matured: 0, interest_waived: 0 }]);
    assert.equal((await call('PUT', '/' + id + '/mature')).status, 400);
    assert.equal((await call('PUT', '/' + id + '/close')).status, 200);
    const [closed] = await (await call()).json();
    assert.equal(status(closed), 'Closed');
    assert.equal(depositTerms(closed).interest, 0);
    assert.equal((await call('PUT', '/' + id + '/close')).status, 409);
    const maturedResponse = await call('POST', '', { ...record, institution: 'SBI', opened: '2024-01-01', matures: '2025-01-01' });
    const { id: maturedId } = await maturedResponse.json();
    assert.equal((await call('PUT', '/' + maturedId + '/mature')).status, 200);
    const [matured] = await (await call()).json();
    assert.equal(status(matured), 'Matured');
    assert.equal(matured.institution, 'SBI');
    assert.equal((await call('PUT', '/' + maturedId, { ...matured, institution: 'ICICI' })).status, 200);
    assert.equal((await (await call()).json()).find(row => row.id === maturedId).institution, 'ICICI');
    assert.deepEqual(depositTerms(matured), { days: 367, interest: 5003 });
    assert.equal((await call('DELETE', '/' + maturedId)).status, 200);
    assert.equal((await call('DELETE', '/' + id)).status, 200);
    assert.equal((await call('DELETE', '/' + id)).status, 404);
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

  } finally {
    sqlite.close();
  }
});

test('deposit term includes both the start and maturity dates', () => {
  assert.deepEqual(depositTerms({
    opened: '2026-10-01', matures: '2027-09-30', principal: 10_000_000, payout: 10_750_000, currency: 'INR',
  }), { days: 365, interest: 750_000 });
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
