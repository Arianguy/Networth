import { INR, minorUnits } from './deposits.js';

export function tradeEmailAmount(value) {
  const amount = String(value ?? '').trim().replace(/^(?:₹|INR)\s*/i, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{1,2})?$/.test(amount)) return NaN;
  return minorUnits(amount.replaceAll(',', ''), INR);
}

export const tradeTypes = ['buy', 'sell', 'bonus', 'split'];
export const grossAmount = trade => trade.price * trade.quantity;
export const tradeCharges = trade => trade.total_charges ?? trade.brokerage + trade.charges;
export const tradeNet = trade => trade.net_amount ?? (grossAmount(trade) + (trade.type === 'sell' ? -1 : 1) * tradeCharges(trade));

// Calculate cumulative allocations before subtracting them so partial matches
// preserve the exact total cost and charges, down to the last paisa.
function shareOf(amount, quantity, total) {
  const divisor = BigInt(total);
  return Number((BigInt(amount) * BigInt(quantity) + divisor / 2n) / divisor);
}

export class StockLedgerError extends Error {}

export function stockLedger(trades, quotes = []) {
  const open = new Map();
  const sales = [];
  const quoteBySecurity = new Map(quotes.map(quote => [quote.security, quote]));
  const ordered = [...trades].sort((a, b) => a.trade_date.localeCompare(b.trade_date) || a.id - b.id);
  for (const trade of ordered) {
    if (!open.has(trade.security)) open.set(trade.security, new Map());
    const accounts = open.get(trade.security);
    const account = trade.broker_account_id ?? null;
    if (!accounts.has(account)) accounts.set(account, []);
    const lots = accounts.get(account);
    if (trade.type === 'buy' || trade.type === 'bonus') {
      lots.push({ acquisition_id: trade.id, acquisition_date: trade.trade_date, quantity: trade.quantity, used: 0, cost: tradeNet(trade), grossCost: grossAmount(trade) });
      continue;
    }
    if (trade.type === 'split') {
      const adjusted = lots.map(lot => (lot.quantity - lot.used) * trade.split_to / trade.split_from);
      if (!lots.length || adjusted.some(quantity => !Number.isSafeInteger(quantity) || quantity <= 0)) {
        throw new StockLedgerError(trade.security + ' split on ' + trade.trade_date + ' needs open lots and must leave whole shares in each lot.');
      }
      for (const [index, lot] of lots.entries()) {
        lot.cost -= shareOf(lot.cost, lot.used, lot.quantity);
        lot.grossCost -= shareOf(lot.grossCost, lot.used, lot.quantity);
        lot.quantity = adjusted[index];
        lot.used = 0;
      }
      continue;
    }
    const net = tradeNet(trade);
    const totalCharges = tradeCharges(trade);
    let matched = 0;
    const allocations = [];
    while (matched < trade.quantity && lots.length) {
      const lot = lots[0];
      const quantity = Math.min(trade.quantity - matched, lot.quantity - lot.used);
      const cost = shareOf(lot.cost, lot.used + quantity, lot.quantity) - shareOf(lot.cost, lot.used, lot.quantity);
      const gross = trade.price * quantity;
      const brokerage = shareOf(trade.brokerage, matched + quantity, trade.quantity) - shareOf(trade.brokerage, matched, trade.quantity);
      const charges = shareOf(trade.charges, matched + quantity, trade.quantity) - shareOf(trade.charges, matched, trade.quantity);
      const allocatedCharges = shareOf(totalCharges, matched + quantity, trade.quantity) - shareOf(totalCharges, matched, trade.quantity);
      const proceeds = trade.net_amount == null ? gross - brokerage - charges :
        shareOf(net, matched + quantity, trade.quantity) - shareOf(net, matched, trade.quantity);
      allocations.push({
        acquisition_id: lot.acquisition_id, acquisition_date: lot.acquisition_date, sale_id: trade.id,
        sale_date: trade.trade_date, broker_account_id: account, quantity, gross, brokerage, charges, total_charges: allocatedCharges, proceeds, cost, realised: proceeds - cost,
      });
      lot.used += quantity;
      matched += quantity;
      if (lot.used === lot.quantity) lots.shift();
    }
    if (matched < trade.quantity) throw new StockLedgerError(trade.security + ' sale on ' + trade.trade_date + ' exceeds the shares available in the selected account on that date.');
    const cost = allocations.reduce((sum, allocation) => sum + allocation.cost, 0);
    sales.push({ ...trade, proceeds: net, cost, realised: net - cost, allocations });
  }

  const holdings = [];
  for (const [security, accounts] of open) {
    const lots = [...accounts.values()].flat();
    if (!lots.length) continue;
    const remainingLots = lots.map(lot => ({
      trade_id: lot.acquisition_id,
      quantity: lot.quantity - lot.used,
      cost: lot.cost - shareOf(lot.cost, lot.used, lot.quantity),
    }));
    const quantity = remainingLots.reduce((sum, lot) => sum + lot.quantity, 0);
    const cost = remainingLots.reduce((sum, lot) => sum + lot.cost, 0);
    const grossCost = lots.reduce((sum, lot) => sum + lot.grossCost - shareOf(lot.grossCost, lot.used, lot.quantity), 0);
    const quote = quoteBySecurity.get(security);
    const value = quote ? quantity * quote.price : null;
    holdings.push({ security, quantity, cost, lots: remainingLots, averageBuyPrice: Math.round(grossCost / quantity), quote, value, unrealised: value === null ? null : value - cost });
  }
  return { holdings: holdings.sort((a, b) => a.security.localeCompare(b.security)), sales: sales.reverse(), trades: ordered.reverse() };
}
