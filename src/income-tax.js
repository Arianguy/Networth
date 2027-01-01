import { depositTerms, INR } from './deposits.js';

const day = 86_400_000;
export const firstTaxReportYear = 2026;

export function financialYear(date) {
  return Number(date.slice(0, 4)) - (date.slice(5, 7) < '04' ? 1 : 0);
}

export function financialYearLabel(year) {
  return `FY ${year}–${String(year + 1).slice(-2)}`;
}

export function fixedDepositInterest(deposit, year) {
  const { days, interest } = depositTerms(deposit);
  if (days <= 0 || interest == null || (deposit.redeemed && !deposit.interest_waived)) return null;

  const opened = Date.parse(deposit.opened);
  const elapsed = boundary => Math.max(0, Math.min(days, (Date.parse(boundary) - opened) / day));
  // Round cumulative allocations in paise so adjacent years reconcile to the total.
  const allocated = boundary => Math.round(interest * (elapsed(boundary) / days));
  return allocated(`${year + 1}-04-01`) - allocated(`${year}-04-01`);
}

export function summarizeFixedDepositInterest(deposits, year) {
  const byBank = new Map();
  let total = 0;
  let unavailable = 0;
  for (const deposit of deposits) {
    if (deposit.currency !== INR || deposit.matures <= `${year}-04-01` ||
      deposit.opened >= `${year + 1}-04-01`) continue;
    const interest = fixedDepositInterest(deposit, year);
    if (interest == null) {
      unavailable++;
    } else if (interest !== 0) {
      total += interest;
      byBank.set(deposit.institution, (byBank.get(deposit.institution) ?? 0) + interest);
    }
  }
  return { byBank, total, unavailable };
}

// Tax Year 2026–27, default regime. All monetary inputs are in paise.
export const taxRateYear = 2026;
const lakh = 10_000_000;
const equityAllowance = 1.25 * lakh;
export const newRegimeSlabs = [0, 5, 10, 15, 20, 25, 30].map((rate, index, rates) => ({
  rate,
  lower: index * 4 * lakh,
  upper: index === rates.length - 1 ? Infinity : (index + 1) * 4 * lakh,
}));

export function equityGains(sales, year, mutualFund = false) {
  const gains = { short: 0, long: 0, review: [] };
  for (const sale of sales) {
    if (financialYear(sale.trade_date) !== year) continue;
    const equity = !mutualFund || (
      /^equity schemes?$/i.test(sale.fund.category?.trim() ?? '') &&
      !/international|overseas|global|fund of funds|\bfof\b/i.test(sale.fund.scheme_name)
    );
    for (const lot of sale.allocations) {
      const acquired = mutualFund ? lot.acquired : lot.acquisition_date;
      if (!equity || acquired < '2018-02-01') {
        gains.review.push(sale.fund?.scheme_name ?? sale.security);
        continue;
      }
      // Compare calendar dates, including the anniversary of a leap-day purchase.
      const date = new Date(acquired);
      const month = date.getUTCMonth();
      date.setUTCFullYear(date.getUTCFullYear() + 1);
      if (date.getUTCMonth() !== month) date.setUTCDate(0);
      const longTerm = Date.parse(sale.trade_date) > date.getTime();
      gains[longTerm ? 'long' : 'short'] += lot.realised;
    }
  }
  return gains;
}

export function estimatePortfolioTax({ ordinary, short, long, resident, dividend = 0, fdInterest = 0 }) {
  ordinary = Math.max(0, ordinary + (resident ? fdInterest : 0));
  const slabIncome = ordinary + (resident ? dividend : 0);
  const dividendTax = resident ? 0 : dividend * 0.20;
  // Short-term losses can offset either type. Long-term losses offset long-term gains only.
  const netLong = Math.max(0, long + Math.min(0, short));
  const netShort = Math.max(0, short);
  const income = Math.round((ordinary + dividend + netShort + netLong) / 1000) * 1000;

  const unusedBasicLimit = resident ? Math.max(0, 4 * lakh - slabIncome) : 0;
  const shortTax = Math.max(0, netShort - unusedBasicLimit) * 0.20;
  const remainingBasicLimit = Math.max(0, unusedBasicLimit - netShort);
  const longTax = Math.max(0, netLong - remainingBasicLimit - equityAllowance) * 0.125;
  const slabAmounts = newRegimeSlabs.map(({ lower, upper }) =>
    Math.max(0, Math.min(slabIncome, upper) - lower));
  const slabTaxes = newRegimeSlabs.map(({ rate }, index) =>
    Math.round(slabAmounts[index] * rate / 100));
  const slabTax = slabTaxes.reduce((total, tax) => total + tax, 0);
  const beforeRebate = slabTax + shortTax + longTax + dividendTax;
  const rebate = !resident ? 0 : income <= 12 * lakh ? Math.min(slabTax, 60_000 * 100) :
    Math.min(slabTax, Math.max(0, beforeRebate - (income - 12 * lakh)));
  const surchargeThreshold = ordinary > 200 * lakh ? 200 * lakh :
    income > 100 * lakh ? 100 * lakh : income > 50 * lakh ? 50 * lakh : 0;
  const surchargeRate = surchargeThreshold === 200 * lakh ? 0.25 :
    surchargeThreshold === 100 * lakh ? 0.15 : surchargeThreshold === 50 * lakh ? 0.10 : 0;
  const residentDividendTax = resident ? Math.min(slabTax, Math.round(slabAmounts.reduce((tax, band, index) => {
    const { lower, upper, rate } = newRegimeSlabs[index];
    const ordinaryBand = Math.max(0, Math.min(ordinary, upper) - lower);
    return tax + (band - ordinaryBand) * rate / 100;
  }, 0))) : 0;
  const cappedTax = residentDividendTax + dividendTax + shortTax + longTax;
  const baseTax = beforeRebate - rebate;
  const surcharge = Math.round((baseTax - cappedTax) * surchargeRate + cappedTax * Math.min(surchargeRate, 0.15));
  let surchargeRelief = 0;
  if (surchargeThreshold) {
    const excess = (surchargeThreshold === 200 * lakh ? ordinary : income) - surchargeThreshold;
    // Preserve special-rate income at the threshold where possible, reducing
    // slab income first, then dividend, short-term and long-term gains.
    let remaining = excess;
    const atThreshold = [ordinary, dividend, netShort, netLong].map(amount => {
      const reduction = Math.min(remaining, amount);
      remaining -= reduction;
      return amount - reduction;
    });
    const [thresholdOrdinary, thresholdDividend, thresholdShort, thresholdLong] = atThreshold;
    const thresholdTax = estimatePortfolioTax({
      ordinary: thresholdOrdinary, dividend: thresholdDividend,
      short: thresholdShort, long: thresholdLong, resident,
    });
    surchargeRelief = Math.max(0, Math.min(surcharge, Math.round(
      baseTax + surcharge - thresholdTax.beforeCess - excess)));
  }
  const beforeCess = baseTax + surcharge - surchargeRelief;
  const cess = Math.round(beforeCess * 0.04);
  return { slabAmounts, slabTaxes, slabTax, shortTax, longTax, dividendTax, rebate, surcharge, surchargeRelief,
    beforeCess, cess, total: Math.round((beforeCess + cess) / 1000) * 1000 };
}
