import assert from 'node:assert/strict';
import { test } from 'node:test';
import { financialYear, fixedDepositInterest } from '../src/income-tax.js';

test('FD interest follows April financial-year boundaries and reconciles to the paisa', () => {
  const deposit = { opened: '2027-03-31', matures: '2027-04-03', principal: 10000, payout: 10100 };
  assert.equal(financialYear('2027-03-31'), 2026);
  assert.equal(financialYear('2027-04-01'), 2027);
  assert.equal(fixedDepositInterest(deposit, 2025), 0);
  assert.equal(fixedDepositInterest(deposit, 2026), 33);
  assert.equal(fixedDepositInterest(deposit, 2027), 67);
  assert.equal(fixedDepositInterest(deposit, 2028), 0);
  assert.equal(fixedDepositInterest({ ...deposit, matures: '2027-04-01' }, 2027), 0);
  assert.equal(fixedDepositInterest({ ...deposit, redeemed: true }, 2026), null);
  assert.equal(fixedDepositInterest({ ...deposit, redeemed: true, interest_waived: true }, 2026), 0);
});

test('a leap financial year receives interest for 366 days', () => {
  const deposit = { opened: '2027-04-01', matures: '2029-04-01', principal: 10000, payout: 10731, matured: true };
  assert.equal(fixedDepositInterest(deposit, 2027), 366);
  assert.equal(fixedDepositInterest(deposit, 2028), 365);
});

test('equity gains use FIFO lot anniversaries and the selected sale financial year', async () => {
  const { equityGains } = await import('../src/income-tax.js');
  const sales = [
    { trade_date: '2027-03-31', allocations: [
      { acquisition_date: '2026-03-31', realised: 500 },
      { acquisition_date: '2026-03-30', realised: 900 },
    ] },
    { trade_date: '2027-04-01', allocations: [{ acquisition_date: '2026-03-30', realised: 800 }] },
  ];
  assert.deepEqual(equityGains(sales, 2026), { short: 500, long: 900, review: [] });
  assert.deepEqual(equityGains(sales, 2027), { short: 0, long: 800, review: [] });
});

test('tax estimate applies shared equity allowance, loss offsets, and resident rebate', async () => {
  const { estimatePortfolioTax } = await import('../src/income-tax.js');
  const estimate = (ordinary, short, long, resident) =>
    estimatePortfolioTax({ ordinary: ordinary * 100, short: short * 100, long: long * 100, resident });
  assert.equal(estimate(0, 100_000, 225_000, false).total, 33_800 * 100);
  assert.equal(estimate(0, -100_000, 225_000, false).total, 0);
  assert.equal(estimate(0, 100_000, -200_000, false).total, 20_800 * 100);
  assert.equal(estimate(0, 100_000, 225_000, true).total, 0);
  assert.equal(estimate(1_200_000, 0, 0, true).total, 0);
  assert.equal(estimate(1_200_000, 0, 0, false).total, 62_400 * 100);
  assert.ok(estimate(5_100_000, 0, 0, true).surchargeRelief > 0);
});

test('manual share dividends use resident slabs or the non-resident dividend rate', async () => {
  const { estimatePortfolioTax } = await import('../src/income-tax.js');
  const income = { ordinary: 0, short: 0, long: 0, dividend: 10_000 * 100 };
  assert.equal(estimatePortfolioTax({ ...income, resident: false }).total, 2080 * 100);
  assert.equal(estimatePortfolioTax({ ...income, resident: true }).total, 0);
  const resident = estimatePortfolioTax({ ...income, ordinary: 1_600_000 * 100, resident: true });
  assert.equal(resident.slabTax, 122_000 * 100);
  assert.deepEqual(resident.slabTaxes, [0, 20_000, 40_000, 60_000, 2_000, 0, 0].map(value => value * 100));
  assert.deepEqual(resident.slabAmounts, [400_000, 400_000, 400_000, 400_000, 10_000, 0, 0].map(value => value * 100));
});

test('NRI dividend surcharge works at one crore and grants relief just above thresholds', async () => {
  const { estimatePortfolioTax } = await import('../src/income-tax.js');
  const estimate = dividend => estimatePortfolioTax({
    ordinary: 0, short: 0, long: 0, dividend: dividend * 100, resident: false,
  });
  const oneCrore = estimate(10_000_000);
  assert.equal(oneCrore.dividendTax, 2_000_000 * 100);
  assert.equal(oneCrore.surcharge, 200_000 * 100);
  assert.equal(oneCrore.total, 2_288_000 * 100);
  assert.deepEqual(oneCrore.slabTaxes, Array(7).fill(0));
  assert.equal(estimate(5_010_000).beforeCess, 1_010_000 * 100);
  assert.equal(estimate(10_010_000).beforeCess, 2_210_000 * 100);
  assert.equal(estimate(30_000_000).surcharge, 900_000 * 100);
});

test('NRE FD interest is exempt in NRI mode while realised equity gains remain taxable', async () => {
  const { estimatePortfolioTax } = await import('../src/income-tax.js');
  const portfolio = { fdInterest: 1_600_000 * 100, ordinary: 0, short: 100_000 * 100, long: 225_000 * 100 };
  const nri = estimatePortfolioTax({ ...portfolio, resident: false });
  const resident = estimatePortfolioTax({ ...portfolio, resident: true });
  assert.equal(nri.slabTax, 0);
  assert.equal(resident.slabTax, 120_000 * 100);
  assert.equal(nri.shortTax, resident.shortTax);
  assert.equal(nri.longTax, resident.longTax);
  assert.equal(nri.total, 33_800 * 100);
});
