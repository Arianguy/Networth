export const fundTradeTypes = ['buy', 'sip', 'dividend_reinvestment', 'sell', 'redemption'];
export const isFundSale = type => type === 'sell' || type === 'redemption';
export const fundScale = 1_000_000;

export function fundDecimal(raw, precision) {
  const [whole, fraction = '', extra] = String(raw ?? '').trim().split('.');
  if (extra !== undefined || !/^\d+$/.test(whole) || !/^\d*$/.test(fraction) || fraction.length > precision) return null;
  const value = Number(whole + fraction.padEnd(precision, '0'));
  return Number.isSafeInteger(value) ? value : null;
}

function prorate(amount, units, totalUnits) {
  const denominator = BigInt(totalUnits);
  return Number((BigInt(amount) * BigInt(units) + denominator / 2n) / denominator);
}

export const fundGrossAmount = (units, nav) => prorate(nav, units, fundScale * fundScale / 100);

export function mutualFundPortfolio(funds, trades) {
  const holdings = [];
  const sales = [];
  const issues = [];
  const byScheme = Object.groupBy(trades, trade => trade.scheme_code);
  for (const fund of funds) {
    const transactions = (byScheme[fund.scheme_code] ?? []).sort((a, b) => a.trade_date.localeCompare(b.trade_date) || a.id - b.id);
    const folios = [];
    for (const [folio, entries] of Object.entries(Object.groupBy(transactions, trade => trade.folio.trim()))) {
      let balance = 0;
      const inconsistent = entries.some(trade => {
        balance += isFundSale(trade.type) ? -trade.units : trade.units;
        return balance < 0;
      });
      if (inconsistent) {
        issues.push({ scheme_code: fund.scheme_code, folio });
        continue;
      }
      const lots = [];
      let oldest = 0;
      for (const trade of entries) {
        if (!isFundSale(trade.type)) {
          lots.push({ trade, remaining: trade.units });
          continue;
        }
        let remaining = trade.units;
        const allocations = [];
        while (remaining > 0) {
          const lot = lots[oldest];
          const units = Math.min(remaining, lot.remaining);
          const cost = prorate(lot.trade.net_amount, lot.remaining, lot.trade.units) -
            prorate(lot.trade.net_amount, lot.remaining - units, lot.trade.units);
          const proceeds = prorate(trade.net_amount, remaining, trade.units) -
            prorate(trade.net_amount, remaining - units, trade.units);
          allocations.push({ acquisition_id: lot.trade.id, folio, acquired: lot.trade.trade_date, sold: trade.trade_date, units, cost, proceeds, realised: proceeds - cost });
          lot.remaining -= units;
          remaining -= units;
          if (!lot.remaining) oldest++;
        }
        const cost = allocations.reduce((sum, lot) => sum + lot.cost, 0);
        sales.push({ ...trade, fund, cost, realised: trade.net_amount - cost, allocations });
      }
      const openLots = lots.slice(oldest);
      if (!balance) continue;
      const cost = openLots.reduce((sum, lot) => sum + prorate(lot.trade.net_amount, lot.remaining, lot.trade.units), 0);
      folios.push({ folio, units: balance, cost });
    }
    const units = folios.reduce((sum, folio) => sum + folio.units, 0);
    if (!units) continue;
    const cost = folios.reduce((sum, folio) => sum + folio.cost, 0);
    const value = fund.nav == null ? null : fundGrossAmount(units, fund.nav);
    holdings.push({ fund, units, cost, averageNav: cost * fundScale / (units * 100), value, unrealised: value == null ? null : value - cost, transactions, folios });
  }
  holdings.sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  sales.sort((a, b) => b.trade_date.localeCompare(a.trade_date) || b.id - a.id);
  return { funds, trades, holdings, sales, issues };
}
