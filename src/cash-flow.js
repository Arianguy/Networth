import { archived, bankKey, daysUntilMaturity, INR } from './deposits.js';

export function cashFlow(deposits, date, monthCount = 12, period = 'rolling') {
  const [year, month] = date.split('-').map(Number);
  const rolling = period === 'rolling';
  const startYear = period === 'financial' && month < 4 ? year - 1 : year;
  const startMonth = period === 'financial' ? 4 : rolling ? month : 1;
  const months = Array.from({ length: monthCount }, (_, i) => {
    const start = new Date(Date.UTC(startYear, startMonth - 1 + i, 1));
    return {
      key: start.toISOString().slice(0, 7),
      label: start.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' }),
      year: start.getUTCFullYear(),
      rows: [], amounts: new Map(), total: 0,
    };
  });
  const banks = new Map();
  const buckets = new Map(months.map(bucket => [bucket.key, bucket]));
  const overdue = [];
  let due = 0, next30 = 0, next90 = 0, late = 0, missing = 0;
  const ordered = deposits.filter(row => row.currency === INR)
    .sort((a, b) => a.matures.localeCompare(b.matures));
  for (const row of ordered) {
    const active = !archived(row);
    const pastMaturity = row.matures < date;
    const bucket = buckets.get(row.matures.slice(0, 7));
    const inPeriod = bucket && active && !pastMaturity;
    const amount = row.payout ?? 0;
    const isOverdue = active && pastMaturity;
    if (isOverdue) {
      overdue.push(row);
      late += amount;
    }
    let inNext90Days = false;
    if (active && !pastMaturity) {
      const days = daysUntilMaturity(row.matures, date);
      inNext90Days = days < 90;
      if (days < 30) next30 += amount;
      if (inNext90Days) next90 += amount;
    }
    if (row.payout == null && (inPeriod || isOverdue || inNext90Days)) missing++;
    if (!inPeriod && !isOverdue) continue;
    const bank = bankKey(row.institution);
    banks.set(bank, row.institution);
    if (!inPeriod) continue;
    bucket.rows.push(row);
    bucket.amounts.set(bank, (bucket.amounts.get(bank) ?? 0) + amount);
    bucket.total += amount;
    due += amount;
  }
  return { months, banks: [...banks].sort(([a], [b]) => a.localeCompare(b)), overdue, due, next30, next90, late, missing };
}
