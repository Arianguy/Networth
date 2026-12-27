import test from 'node:test';
import assert from 'node:assert/strict';
import { cashFlow } from '../src/cash-flow.js';

test('maturities separate overdue, 30-day and calendar windows across year-end', () => {
  const fd = (matures, payout, extra = {}) => ({matures, payout, currency:'INR', institution:'AXIS', ...extra});
  const plan = cashFlow([
    fd('2027-11-30', 800), fd('2026-12-10', 100), fd('2026-12-09', 50),
    fd('2027-01-08', 200), fd('2027-01-09', 400, {institution:'HDFC'}),
    fd('2027-12-01', 900), fd('2026-12-01', 600, {matured:true}),
    fd('2027-01-01', 99, {redeemed:true}), fd('2027-01-02', null),
    fd('2027-01-01', 99, {currency:'USD'}),
  ], '2026-12-10');
  assert.equal(plan.months.length, 12);
  assert.equal(plan.late, 50);
  assert.equal(plan.next30, 300);
  assert.equal(plan.due, 1500);
  assert.equal(plan.months[1].total, 600);
  assert.equal(plan.months[1].amounts.get('hdfc'), 400);
  assert.equal(plan.missing, 1);
});

test('forecast extends in 12-month increments and excludes archived deposits from 90-day and overdue totals', () => {
  const fd = (matures, payout, extra = {}) => ({ matures, payout, currency: 'INR', institution: 'SBI', ...extra });
  const deposits = [
    fd('2027-01-01', 10), fd('2027-03-31', 20), fd('2027-04-01', 40),
    fd('2028-12-01', 80), fd('2029-12-01', 160), fd('2030-12-31', 320),
    fd('2031-01-01', 640),
    fd('2026-12-01', 1000, { matured: 1 }),
    fd('2026-12-02', 1000, { redeemed: 1 }),
    fd('2027-01-02', 1000, { matured: 1 }),
  ];
  for (const [months, total] of [[12, 70], [24, 150], [36, 310], [48, 630]]) {
    const plan = cashFlow(deposits, '2027-01-01', months);
    assert.equal(plan.months.length, months);
    assert.equal(plan.due, total);
    assert.equal(plan.next30, 10);
    assert.equal(plan.next90, 30);
    assert.deepEqual(plan.overdue, []);
    assert.equal(plan.late, 0);
  }
});

test('fixed-year views exclude archived and overdue deposits and keep upcoming totals relative to today', () => {
  const fd = (matures, payout, fields = {}) => ({ matures, payout, currency: 'INR', institution: 'SBI', ...fields });
  const deposits = [
    fd('2026-03-31', 1, { matured: 1 }),
    fd('2026-04-01', 10, { matured: 1 }),
    fd('2026-12-31', 20),
    fd('2027-01-01', 40, { matured: 1 }),
    fd('2027-02-01', 100, { redeemed: 1 }),
    fd('2027-03-31', 80),
    fd('2027-04-01', 160),
  ];
  const calendar = cashFlow(deposits, '2027-03-15', 12, 'calendar');
  const financial = cashFlow(deposits, '2027-03-15', 12, 'financial');
  assert.equal(calendar.months.length, 12);
  assert.equal(calendar.months[0].key, '2027-01');
  assert.equal(calendar.months.at(-1).key, '2027-12');
  assert.equal(calendar.due, 240);
  assert.equal(financial.months.length, 12);
  assert.equal(financial.months[0].key, '2026-04');
  assert.equal(financial.months.at(-1).key, '2027-03');
  assert.equal(financial.due, 80);
  assert.equal(financial.late, 20);
  assert.equal(financial.next30, 240);
  assert.equal(financial.next90, calendar.next90);
  assert.equal(cashFlow(deposits, '2027-04-01', 12, 'financial').months[0].key, '2027-04');
  const nextYearDeposit = fd('2028-03-31', 320);
  const extendedFinancial = cashFlow([...deposits, nextYearDeposit], '2027-03-15', 24, 'financial');
  assert.equal(extendedFinancial.months.at(-1).key, '2028-03');
  assert.equal(extendedFinancial.due, 560);
  const extendedCalendar = cashFlow([...deposits, nextYearDeposit], '2027-03-15', 36, 'calendar');
  assert.equal(extendedCalendar.months.at(-1).key, '2029-12');
  assert.equal(extendedCalendar.due, 560);
});
