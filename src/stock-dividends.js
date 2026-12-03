// The displayed estimate uses shares held before trades on the ex-date.
export function dividendHistory(trades, events) {
  const orderedTrades = [...trades].sort((a, b) => a.trade_date.localeCompare(b.trade_date) || a.id - b.id);
  const accounts = new Map();
  let tradeIndex = 0;
  const history = [];
  for (const event of [...events].sort((a, b) => a.ex_date.localeCompare(b.ex_date))) {
    while (tradeIndex < orderedTrades.length && orderedTrades[tradeIndex].trade_date < event.ex_date) {
      const trade = orderedTrades[tradeIndex++];
      const account = trade.broker_account_id ?? null;
      const quantity = accounts.get(account) ?? 0;
      const next = trade.type === 'split' ? quantity * trade.split_to / trade.split_from :
        trade.type === 'sell' ? quantity - trade.quantity : quantity + trade.quantity;
      accounts.set(account, next);
    }
    const shares = [...accounts.values()].reduce((sum, quantity) => sum + quantity, 0);
    if (shares > 0) {
      const gross = Number((BigInt(shares) * BigInt(event.amount_micros) + 5000n) / 10000n);
      history.push({ ...event, shares, gross });
    }
  }
  return history.reverse();
}
