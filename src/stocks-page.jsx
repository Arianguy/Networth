import React, { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { FloatingAddButton } from './floating-add-button';
import { useDialog } from './bank-forms';
import { DateField } from './date-field';
import { ExpandableSearch } from './expandable-search';
import { calendar, INR, money, minorUnits, parseDisplayDate, today } from './deposits';
import catalog from './stock-catalog.json';
import { matchStockDirectory } from './stock-directory';
import { stockLedger, tradeCharges, tradeEmailAmount, tradeNet, tradeTypes } from './stocks';

const stockAmount = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const currency = value => value == null ? '—' : <span className="stock-amount">{stockAmount.format(value / 100)}</span>;
const stockChange = (amount, display = currency(amount)) =>
  <span className={amount > 0 ? 'stock-gain' : amount < 0 ? 'stock-loss' : undefined}>{display}</span>;
const inputAmount = value => value == null ? '' : (value / 100).toFixed(2);

function StockPicker({ value, setValue, securities, selected }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const query = value.trim().toUpperCase();
  const [directory, setDirectory] = useState(null);
  useEffect(() => {
    if (!open || query.length < 2 || query.length > 100) return;
    let current = true;
    const timeout = setTimeout(async () => {
      try {
        const entries = await api('/api/stocks/directory?q=' + encodeURIComponent(query));
        if (current) {
          setDirectory({ query, entries });
          setActive(-1);
        }
      } catch {
        // The bundled directory and saved symbols remain available.
      }
    }, 250);
    return () => { current = false; clearTimeout(timeout); };
  }, [open, query]);
  const options = new Map(securities.map(symbol => [symbol, { symbol, name: '', exchange: '' }]));
  for (const item of catalog) options.set(item.symbol, item);
  if (directory?.query === query) {
    for (const item of directory.entries) options.set(item.symbol, item);
  }
  const matches = matchStockDirectory([...options.values()], query);
  const expanded = open && matches.length > 0;
  function choose(item) {
    setValue(item.symbol);
    setOpen(false);
    setActive(-1);
    selected(item);
  }
  return <div className="stock-picker span" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) { setOpen(false); setActive(-1); }
  }}>
    <label htmlFor="stock-symbol">Symbol or ISIN</label>
    <input id="stock-symbol" name="security" value={value} onChange={event => {
      setValue(event.target.value);
      setOpen(true);
      setActive(-1);
    }} onFocus={() => setOpen(true)} autoComplete="off" role="combobox" aria-autocomplete="list"
      aria-expanded={expanded} aria-controls={expanded ? 'stock-suggestions' : undefined}
      aria-activedescendant={expanded && active >= 0 ? 'stock-suggestion-' + active : undefined}
      placeholder="Search symbol or company name" maxLength="100" required autoFocus
      onKeyDown={event => {
        if (['ArrowDown', 'ArrowUp'].includes(event.key) && matches.length) {
          event.preventDefault();
          setOpen(true);
          setActive(index => event.key === 'ArrowDown' ? (index + 1) % matches.length : index <= 0 ? matches.length - 1 : index - 1);
        } else if (event.key === 'Enter' && expanded && active >= 0) {
          event.preventDefault();
          choose(matches[active]);
        } else if (event.key === 'Escape' && expanded) {
          event.preventDefault();
          setOpen(false);
          setActive(-1);
        }
      }} />
    {expanded && <ul id="stock-suggestions" className="stock-suggestions" role="listbox" aria-label="Stock suggestions">
      {matches.map((item, index) => <li key={item.symbol + ':' + item.exchange} id={'stock-suggestion-' + index}
        role="option" aria-selected={index === active} onPointerDown={event => event.preventDefault()} onClick={() => choose(item)}>
        <strong>{item.symbol}</strong><span>{item.name}</span>{item.exchange && <small>{item.exchange}</small>}
      </li>)}
    </ul>}
  </div>;
}

function BrokerAccountEditor({ close, saved }) {
  const dialog = useDialog();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      saved(await api('/api/stocks/broker-accounts', 'POST', Object.fromEntries(new FormData(event.currentTarget))));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return <dialog ref={dialog} aria-labelledby="broker-account-heading" onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <h2 id="broker-account-heading">Add Broker Account</h2>
    <form onSubmit={submit}>
      <div className="form-grid">
        <label>Broker<input name="broker" maxLength="100" required autoFocus /></label>
        <label>Account reference<input name="account_reference" maxLength="100" placeholder="Account name or client ID" required /></label>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="quiet" onClick={close} disabled={busy}>Cancel</button><button className="primary" disabled={busy}>Save Account</button></div>
    </form>
  </dialog>;
}

const brokerLabel = account => account ? account.broker + ' · ' + account.account_reference : '—';
const unassignedAccount = 'unassigned';

function StockEditor({ editor, securities, trades, accounts, addAccount, close, saved }) {
  const dialog = useDialog();
  const formRef = useRef(null);
  const { trade, quote, newSale } = editor;
  const [accountId, setAccountId] = useState(String(trade?.broker_account_id ?? ''));
  const [security, setSecurity] = useState(trade?.security ?? newSale ?? '');
  const initialDate = trade?.trade_date ?? quote?.quote?.quote_date ?? today();
  const [tradeDate, setTradeDate] = useState(initialDate);
  const [quantity, setQuantity] = useState(trade ? String(trade.quantity || '') : null);
  const [addingAccount, setAddingAccount] = useState(false);
  const [exchange, setExchange] = useState(trade?.exchange ?? '');
  const [type, setType] = useState(trade?.type ?? (newSale ? 'sell' : 'buy'));
  const [netAmount, setNetAmount] = useState(trade ? inputAmount(tradeNet(trade)) : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const cashTrade = type === 'buy' || type === 'sell';
  const split = type === 'split';
  const assistedSale = !trade && !quote && type === 'sell';
  const availableAccounts = new Map();
  if (assistedSale && tradeDate && tradeDate <= today()) {
    const symbol = security.trim().toUpperCase();
    const eligibleTrades = trades.filter(row => row.security === symbol && row.trade_date <= tradeDate);
    const byId = new Map(eligibleTrades.map(row => [row.id, row]));
    const lots = stockLedger(eligibleTrades).holdings[0]?.lots ?? [];
    for (const lot of lots) {
      const id = String(byId.get(lot.trade_id).broker_account_id ?? unassignedAccount);
      availableAccounts.set(id, (availableAccounts.get(id) ?? 0) + lot.quantity);
    }
  }
  const selectedAccount = !assistedSale ? accountId
    : availableAccounts.size === 1 ? availableAccounts.keys().next().value
    : availableAccounts.has(accountId) ? accountId : '';
  const availableShares = availableAccounts.get(selectedAccount);
  const maxShares = Math.min(availableShares ?? 1_000_000, 1_000_000);
  const shareValue = quantity ?? (availableShares ? String(maxShares) : '');
  const title = quote ? 'Update market price' : trade ? 'Edit stock transaction' : 'Add stock transaction';

  function updateNetAmount(form, tradeType) {
    const quantity = Number(form.elements.quantity.value);
    const price = tradeEmailAmount(form.elements.price.value);
    const totalCharges = tradeEmailAmount(form.elements.total_charges.value || '0');
    const amount = tradeNet({ type: tradeType, quantity, price, total_charges: totalCharges });
    setNetAmount(quantity > 0 && price > 0 && Number.isSafeInteger(amount) && amount >= 0 ? inputAmount(amount) : '');
  }
  useEffect(() => {
    if (assistedSale) updateNetAmount(formRef.current, 'sell');
  }, [assistedSale, shareValue]);

  function changeSecurity(value) {
    if (assistedSale && security.trim().toUpperCase() !== value.trim().toUpperCase()) {
      setAccountId('');
      setQuantity(null);
    }
    setSecurity(value);
  }

  async function submit(event) {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget));
    const body = quote
      ? { security: quote.security, quote_date: parseDisplayDate(form.date), price: minorUnits(form.price, INR) }
      : { security: form.security, type, trade_date: parseDisplayDate(form.date), quantity: Number(form.quantity),
        price: tradeEmailAmount(form.price), total_charges: tradeEmailAmount(form.total_charges), net_amount: tradeEmailAmount(form.net_amount),
        exchange: form.exchange, broker_account_id: selectedAccount && selectedAccount !== unassignedAccount ? Number(selectedAccount) : null,
        broker: trade?.broker_account_id ? '' : trade?.broker, notes: form.notes,
        split_from: Number(form.split_from), split_to: Number(form.split_to) };
    await mutate(quote || trade ? 'PUT' : 'POST', body);
  }
  async function mutate(method, body) {
    setBusy(true);
    setError('');
    try {
      await api(quote ? '/api/stocks/quotes' : '/api/stocks/trades' + (trade ? '/' + trade.id : ''), method, body, trade?.record_version);
      saved();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return <><dialog ref={dialog} aria-labelledby="stock-editor-heading" onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <h2 id="stock-editor-heading">{title}</h2>
    <form ref={formRef} onSubmit={submit} onChange={event => {
      if (!quote && cashTrade && ['quantity', 'price', 'total_charges'].includes(event.target.name)) {
        updateNetAmount(event.currentTarget, type);
      }
    }}>
      <div className="form-grid">
        {quote ? <label>Stock<input value={quote.security} readOnly /></label> : <>
          <StockPicker value={security} setValue={changeSecurity} securities={securities} selected={item => { if (item.exchange) setExchange(item.exchange); }} />
          <label>Transaction type<select value={type} onChange={event => {
            const nextType = event.target.value;
            if (!trade && (nextType === 'sell' || type === 'sell')) {
              setAccountId('');
              setQuantity(null);
            }
            setType(nextType);
            if ((trade || (type !== 'sell' && nextType !== 'sell')) && cashTrade && (nextType === 'buy' || nextType === 'sell')) updateNetAmount(event.target.form, nextType);
            else setNetAmount('');
          }}>{tradeTypes.map(item => <option key={item} value={item}>{item[0].toUpperCase() + item.slice(1)}</option>)}</select></label>
        </>}
        <DateField label={quote ? 'Quote date' : 'Trade date'} name="date" defaultValue={initialDate} onDateInput={form => {
          const date = parseDisplayDate(form.elements.date.value);
          if (assistedSale && date !== tradeDate) setQuantity(null);
          setTradeDate(date);
        }} />
        {!quote && (split ? <>
          <label>Old shares<input name="split_from" type="number" min="1" max="1000" step="1" defaultValue={trade?.split_from || ''} required /></label>
          <label>New shares<input name="split_to" type="number" min="1" max="1000" step="1" defaultValue={trade?.split_to || ''} required /></label>
        </> : <label>Shares<input name="quantity" type="number" min="1" max={maxShares} step="1" value={shareValue}
          onChange={event => setQuantity(event.currentTarget.value)} disabled={assistedSale && !selectedAccount} required /></label>)}
        {(quote || cashTrade) && <label>Price per share (INR)<input name="price" inputMode="decimal" defaultValue={inputAmount(quote?.quote?.price ?? trade?.price)} required /></label>}
        {!quote && <>
          {cashTrade && <>
            <label>Total Charges (INR)<input name="total_charges" inputMode="decimal" defaultValue={trade ? inputAmount(tradeCharges(trade)) : '0.00'} required /></label>
            <label>Net Amount {type === 'sell' ? '(received)' : '(paid)'}<input name="net_amount" inputMode="decimal" value={netAmount} onChange={event => setNetAmount(event.target.value)} required /></label>
          </>}
          <label>Exchange<input name="exchange" maxLength="20" value={exchange} onChange={event => setExchange(event.target.value)} placeholder="NSE or BSE" /></label>
          <div className="bank-picker span">
            <label>Broker account<select value={selectedAccount} required={assistedSale} onChange={event => {
              setAccountId(event.currentTarget.value);
              if (assistedSale) setQuantity(null);
            }}>
              {assistedSale ? <>
                <option value="" disabled>{availableAccounts.size ? 'Select a broker account' : 'No shares available'}</option>
                {[...availableAccounts].map(([id, shares]) => <option key={id} value={id}>
                  {id === unassignedAccount ? 'No broker account' : brokerLabel(accounts.find(account => String(account.id) === id))} · {shares} shares
                </option>)}
              </> : <>
                <option value="">{trade?.broker && !trade.broker_account_id ? trade.broker + ' (existing trade)' : 'No broker account'}</option>
                {accounts.map(account => <option key={account.id} value={account.id}>{brokerLabel(account)}</option>)}
              </>}
            </select></label>
            {!assistedSale && <button className="quiet" type="button" disabled={busy} onClick={() => setAddingAccount(true)}>＋ Add Account</button>}
          </div>
          <label className="span">Notes<textarea name="notes" maxLength="1000" rows="2" defaultValue={trade?.notes} /></label>
        </>}
      </div>
      {!quote && type === 'sell' && <p className="stock-dividend-note">Sells use the oldest available shares in the selected broker account first (FIFO).</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {confirmDelete && <p role="alert">Remove this transaction? Its previous record will be kept in change history.</p>}
      <div className="dialog-actions">
        {trade && <button className="danger" type="button" disabled={busy} onClick={() => confirmDelete ? mutate('DELETE') : setConfirmDelete(true)}>{confirmDelete ? 'Confirm deletion' : 'Delete transaction'}</button>}
        <button className="quiet" type="button" onClick={close} disabled={busy}>Cancel</button>
        <button className="primary" disabled={busy || (assistedSale && !selectedAccount)}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
  </dialog>
  {addingAccount && <BrokerAccountEditor close={() => setAddingAccount(false)} saved={account => {
    addAccount(account);
    setAccountId(String(account.id));
    setAddingAccount(false);
  }} />}
  </>;
}

export function StockList({ columns, rows, render, empty, toggle }) {
  if (!rows.length) return <p className="empty">{empty}</p>;
  return <div className="stock-display">
    <div className="table-scroll stock-table"><table>
      <thead><tr>{columns.map(column => <th key={column}>{column}</th>)}<th>Actions</th></tr></thead>
      <tbody>{rows.map(row => {
        const { key, name, values, action, details, expanded } = render(row);
        return <React.Fragment key={key}>
          <tr className={toggle ? 'stock-summary-row' : undefined} onClick={toggle ? event => {
            if (!event.target.closest('button, a')) toggle(row);
          } : undefined}>
            <th scope="row">{name}</th>{values.map((value, index) => <td key={columns[index + 1]}>{value}</td>)}<td>{action}</td>
          </tr>
          {expanded && <tr className="stock-detail-row"><td colSpan={columns.length + 1}>{details}</td></tr>}
        </React.Fragment>;
      })}</tbody>
    </table></div>
    <div className="stock-cards">{rows.map(row => {
      const { key, name, values, action, details, expanded } = render(row);
      return <article className="deposit-card" key={key}><div className="deposit-card-head"><h3>{name}</h3>{action}</div><dl>
        {values.map((value, index) => <div key={columns[index + 1]}><dt>{columns[index + 1]}</dt><dd>{value}</dd></div>)}
      </dl>{expanded && details}</article>;
    })}</div>
  </div>;
}

const holdingsColumns = ['Stock', 'Qty', 'Avg Price', 'Current Price', 'Investment', 'Current Value', 'P&L', 'P&L %', 'Weight %', '52W Range', 'Sector', 'Dividend', 'Day Change'];
const lotColumns = ['Trans type', 'Qty', 'Buy Price', 'Date', 'Investment', 'Current Value', 'P&L', 'Days Held', 'Broker/Exchange'];
const percentage = (amount, base) => amount == null || !base ? '—' : (amount / base * 100).toFixed(2) + '%';

function HoldingLots({ holding, trades, accounts, edit }) {
  const todayDate = today();
  const byId = new Map(trades.map(trade => [trade.id, trade]));
  return <section className="stock-lot-details" aria-label={holding.security + ' transactions'}>
    <StockList columns={lotColumns} rows={holding.lots} empty="No open transactions." render={lot => {
      const trade = byId.get(lot.trade_id);
      const value = holding.quote ? holding.quote.price * lot.quantity : null;
      const pnl = value === null ? null : value - lot.cost;
      const broker = trade.broker_account_id ? brokerLabel(accounts.find(account => account.id === trade.broker_account_id)) : trade.broker;
      const days = (Date.parse(todayDate) - Date.parse(trade.trade_date)) / 86400000;
      return {
        key: trade.id, name: trade.type === 'bonus' ? 'Bonus' : 'Buy',
        values: [lot.quantity, currency(trade.price), calendar(trade.trade_date), currency(lot.cost), currency(value),
          <>{stockChange(pnl)}{pnl !== null && <small className="reference">{stockChange(pnl, percentage(pnl, lot.cost))}</small>}</>,
          <span className="holding-period">{days} days <span className={'badge ' + (days > 365 ? 'holding-long' : 'holding-short')}>{days > 365 ? 'LTCG' : 'STCG'}</span></span>,
          <span className="stock-lot-broker">{[broker, trade.exchange].filter(Boolean).join(' / ') || '—'}</span>],
        action: edit(trade),
      };
    }} />
  </section>;
}

const dividendEndpoint = security => '/api/stocks/dividends?security=' + encodeURIComponent(security);
const grossDividends = history => history.reduce((sum, row) => sum + row.gross, 0);

function DividendDetails({ stock, close, updated, bulkSyncing }) {
  const dialog = useDialog();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const endpoint = dividendEndpoint(stock.security);
  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const saved = await api(endpoint);
        if (current) setData(saved);
      } catch (err) {
        if (current) setError(err.message);
      } finally {
        if (current) setBusy(false);
      }
    }
    load();
    return () => { current = false; };
  }, [endpoint, bulkSyncing]);
  async function sync() {
    setBusy(true);
    setError('');
    try {
      const result = await api(endpoint, 'POST');
      setData(result);
      updated(stock.security, grossDividends(result.history));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  const history = (data?.history ?? []).filter(row => !stock.until || row.ex_date <= stock.until);
  const total = history.reduce((sum, row) => sum + row.gross, 0);

  return <dialog ref={dialog} className="stock-dividend-dialog" aria-labelledby="stock-dividend-heading"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <h2 id="stock-dividend-heading">{stock.security} dividends</h2>
    <p className="stock-dividend-note">Estimated gross dividends based on the shares held before each ex-date.</p>
    {stock.until && <p>Stock history through {calendar(stock.until)}</p>}
    {data?.sync && <p className="stock-dividend-note">
      Dividend history through {calendar(data.sync.through_date)}{data.source === 'nse' && ' · Synced from NSE'}
    </p>}
    {error && <p className="error" role="alert">{error}</p>}
    {history.length ? <>
      <p className="stock-dividend-total"><strong>Estimated gross {currency(total)}</strong></p>
      <div className="table-scroll"><table>
        <thead><tr><th>Ex-date</th><th>Per share</th><th>Eligible shares</th><th>Estimated gross</th></tr></thead>
        <tbody>{history.map(row => <tr key={row.ex_date}>
          <th scope="row">{calendar(row.ex_date)}</th>
          <td>{new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(row.amount_micros / 1_000_000)}</td>
          <td>{row.shares}</td><td>{currency(row.gross)}</td>
        </tr>)}</tbody>
      </table></div>
    </> : data && <p className="stock-dividend-note">{data.sync ? 'No eligible dividends in the synced history.' : 'Sync dividends to load the stock’s history.'}</p>}
    <div className="dialog-actions">
      <button className="quiet" onClick={close} disabled={busy}>Close</button>
      <button className="primary" onClick={sync} disabled={busy || bulkSyncing}>{bulkSyncing ? 'Syncing all holdings…' : busy ? 'Loading…' : 'Sync Dividends'}</button>
    </div>
  </dialog>;
}

function SaleLots({ sale }) {
  const columns = ['Shares', 'Cost basis', 'Net proceeds', 'Realised P&L'];
  const values = lot => [lot.quantity, currency(lot.cost), currency(lot.proceeds), stockChange(lot.realised)];
  return <section className="stock-lot-details stock-sale-lots" aria-label={`Matched lots for ${sale.security} sale on ${calendar(sale.trade_date)}`}>
    <table>
      <thead><tr><th scope="col">Acquired</th>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
      <tbody>{sale.allocations.map(lot => <tr key={lot.acquisition_id}>
        <th scope="row">{calendar(lot.acquisition_date)}</th>
        {values(lot).map((value, index) => <td key={columns[index]}>{value}</td>)}
      </tr>)}</tbody>
    </table>
    <div className="stock-sale-lot-cards">{sale.allocations.map(lot => <article key={lot.acquisition_id}>
      <h3>Acquired {calendar(lot.acquisition_date)}</h3>
      <dl>{values(lot).map((value, index) => <div key={columns[index]}><dt>{columns[index]}</dt><dd>{value}</dd></div>)}</dl>
    </article>)}</div>
  </section>;
}

export function StocksPage() {
  const summaryRef = useRef(null);
  const listRef = useRef(null);
  const [data, setData] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [error, setError] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [showTransactions, setShowTransactions] = useState(false);
  const [search, setSearch] = useState('');
  const [editor, setEditor] = useState(null);
  const [expandedSaleId, setExpandedSaleId] = useState(null);
  const [dividendStock, setDividendStock] = useState(null);
  const [expanded, setExpanded] = useState(new Set());
  const [priceUpdate, setPriceUpdate] = useState(false);
  const [priceNotice, setPriceNotice] = useState(null);
  const [dividendProgress, setDividendProgress] = useState(null);
  const [dividendNotice, setDividendNotice] = useState(null);
  async function load() {
    setError('');
    try {
      const [stocks, savedAccounts] = await Promise.all([api('/api/stocks'), api('/api/stocks/broker-accounts')]);
      setAccounts(savedAccounts);
      setData(stocks);
    } catch (err) { setError(err.message); }
  }
  useEffect(() => { load(); }, []);
  useEffect(() => {
    const summary = summaryRef.current;
    const list = listRef.current;
    if (!summary || !list) return;
    const updateHeaderOffset = () => {
      list.style.setProperty('--stock-summary-height', summary.getBoundingClientRect().height + 'px');
    };
    updateHeaderOffset();
    const observer = new ResizeObserver(updateHeaderOffset);
    observer.observe(summary);
    return () => observer.disconnect();
  }, [data, error]);
  const filter = rows => rows.filter(row => row.security.includes(search.trim().toUpperCase()));
  async function syncDividends() {
    const securities = data.holdings.map(row => row.security);
    setDividendProgress({ done: 0, total: securities.length });
    setDividendNotice(null);
    const failed = [];
    try {
      for (const [index, security] of securities.entries()) {
        try {
          const result = await api(dividendEndpoint(security), 'POST');
          setData(previous => ({
            ...previous, dividends: { ...previous.dividends, [security]: grossDividends(result.history) },
          }));
        } catch {
          failed.push(security);
        }
        setDividendProgress({ done: index + 1, total: securities.length });
      }
      setDividendNotice({ synced: securities.length - failed.length, total: securities.length, failed });
    } finally {
      setDividendProgress(null);
    }
  }
  async function syncPrices() {
    const holdings = data.holdings;
    setPriceUpdate(true);
    setPriceNotice(null);
    const quotes = new Map();
    const failed = [];
    let paused = '';
    try {
      for (const [index, row] of holdings.entries()) {
        try {
          const quote = await api('/api/stocks/quotes/refresh', 'POST', { security: row.security, yahoo_only: true });
          quotes.set(row.security, quote);
        } catch (err) {
          if (err.status !== 429) {
            failed.push(row);
            continue;
          }
          const remaining = holdings.slice(index);
          for (let start = 0; start < remaining.length; start += 100) {
            const batch = remaining.slice(start, start + 100);
            try {
              const fallback = await api('/api/stocks/quotes/refresh', 'POST', { securities: batch.map(holding => holding.security) });
              for (const quote of fallback.quotes) quotes.set(quote.security, quote);
            } catch (error) {
              paused = error.message;
            }
            failed.push(...batch.filter(holding => !quotes.has(holding.security)));
          }
          break;
        }
      }
      setData(previous => ({
        ...previous,
        holdings: previous.holdings.map(holding => {
          const quote = quotes.get(holding.security);
          if (!quote) return holding;
          const value = quote.price * holding.quantity;
          return { ...holding, quote, value, unrealised: value - holding.cost };
        }),
      }));
      const closing = [...quotes.values()].filter(quote => quote.source === 'nse-close');
      setPriceNotice({
        message: `Synced ${quotes.size} of ${holdings.length} stock prices.` + (closing.length ? ` Used NSE closing prices for ${closing.length} (${calendar(closing[0].quote_date)}).` : '') + (paused ? ' ' + paused :
          failed.length ? ' Quotes unavailable for ' + failed.map(row => row.security).join(', ') + '.' : ''),
        failed,
      });
    } finally {
      setPriceUpdate(false);
    }
  }
  function toggleHolding(security) {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(security)) next.delete(security);
      else next.add(security);
      return next;
    });
  }
  function toggleSale(id) {
    setExpandedSaleId(previous => previous === id ? null : id);
  }
  const holdings = data?.holdings ?? [];
  const portfolioValue = holdings.every(row => row.value !== null)
    ? holdings.reduce((sum, row) => sum + row.value, 0) : null;
  const invested = holdings.reduce((sum, row) => sum + row.cost, 0);
  const previousValue = holdings.every(row => row.quote?.previous_close != null)
    ? holdings.reduce((sum, row) => sum + row.quote.previous_close * row.quantity, 0) : null;
  const dayProfit = portfolioValue == null || previousValue == null ? null : portfolioValue - previousValue;
  const totalProfit = portfolioValue == null ? null : portfolioValue - invested;
  const summaryAmount = amount => amount == null ? '—' : money(amount, INR);
  const profitMetric = (profit, base) => stockChange(profit, <>
    {summaryAmount(profit)}{profit != null && base > 0 && <> ({percentage(profit, base)})</>}
  </>);
  const edit = trade => <button className="quiet" onClick={() => setEditor({ trade })} aria-label={`Edit ${trade.security} ${trade.type} on ${trade.trade_date}`}>Edit</button>;

  return <>
    <header className="page-head">
      <div><div className="eyebrow">Personal portfolio</div><div className="stock-card-heading"><h1>Stocks</h1>
        <button className="quiet" disabled={priceUpdate || !data?.holdings.length} onClick={syncPrices}>{priceUpdate ? 'Syncing…' : 'Sync Price'}</button>
        <button type="button" className="quiet" disabled={!!dividendProgress || !data?.holdings.length} onClick={syncDividends}>
          {dividendProgress ? `Syncing dividends ${dividendProgress.done}/${dividendProgress.total}` : 'Sync Dividend'}
        </button>
      </div></div>
      <div className="stock-header-actions">
        <FloatingAddButton label="Add Transaction" onClick={() => setEditor({})} />
        {data && !error && (
          <div className="stock-header-controls">
            <label className="archive-switch">
              <span className={!showTransactions && !showArchived ? 'current-view' : undefined} aria-hidden="true">Active</span>
              <input type="checkbox" role="switch" aria-label="Show archived stock sales" checked={showArchived} onChange={event => {
                setShowArchived(event.currentTarget.checked);
                setShowTransactions(false);
              }} />
              <span className={!showTransactions && showArchived ? 'current-view' : undefined} aria-hidden="true">Archived</span>
            </label>
            <button type="button" className="quiet stock-view-icon" aria-label="Transactions"
              aria-pressed={showTransactions} onClick={() => setShowTransactions(previous => !previous)}>
              <span aria-hidden="true">☷</span>
              <span className="stock-view-tooltip" aria-hidden="true">Transactions</span>
            </button>
            <ExpandableSearch query={search} setQuery={setSearch} label="Search stocks" placeholder="Search symbol or ISIN" />
          </div>
        )}
      </div>
    </header>
    {data && !error && <section ref={summaryRef} className="dashboard-card stock-portfolio-summary" aria-label="Stock portfolio summary">
      <dl>
        <div><dt>Total investment</dt><dd>{summaryAmount(invested)}</dd></div>
        <div><dt>Current value</dt><dd>{summaryAmount(portfolioValue)}</dd></div>
        <div><dt>Day’s P&L</dt><dd>{profitMetric(dayProfit, previousValue)}</dd></div>
        <div><dt>Total P&L</dt><dd>{profitMetric(totalProfit, invested)}</dd></div>
      </dl>
    </section>}
    {error ? <div className="panel empty"><p role="alert">{error}</p><button className="quiet" onClick={load}>Try again</button></div> : !data ? <p role="status">Loading stocks…</p> : <section ref={listRef} className="panel stock-list-panel">
      {priceNotice && <div className="stock-quote-notice">
        <p role={priceNotice.failed.length ? 'alert' : 'status'}>{priceNotice.message}</p>
        {priceNotice.failed.map(row => <button key={row.security} className="quiet" onClick={() => setEditor({ quote: row })}>Enter {row.security} price manually</button>)}
      </div>}
      {dividendNotice && <div className="stock-quote-notice" role="status">
        <p>Synced dividends for {dividendNotice.synced} of {dividendNotice.total} holdings.
          {dividendNotice.failed.length > 0 && ` Could not sync ${dividendNotice.failed.join(', ')}. Any saved history was kept.`}</p>
      </div>}
      {!showTransactions && !showArchived && <StockList toggle={row => toggleHolding(row.security)} columns={holdingsColumns}
        rows={filter(holdings)} empty="No open holdings match this view."
        render={row => {
          const isExpanded = expanded.has(row.security);
          const info = catalog.find(item => item.symbol === row.security);
          const quote = row.quote;
          const dayChange = quote?.previous_close ? quote.price - quote.previous_close : null;
          return {
            key: row.security,
            name: <><button type="button" className="stock-disclosure" aria-expanded={isExpanded}
              onClick={() => toggleHolding(row.security)}><span aria-hidden="true">{isExpanded ? '▾' : '▸'}</span>{row.security}</button>
              {info && <small className="reference">{info.name} · {info.exchange}</small>}</>,
            values: [row.quantity, currency(row.averageBuyPrice),
              row.quote ? <>{currency(row.quote.price)}<small className="reference">{calendar(row.quote.quote_date)}</small></> : '—',
              currency(row.cost), currency(row.value), stockChange(row.unrealised), stockChange(row.unrealised, percentage(row.unrealised, row.cost)),
              percentage(row.value, portfolioValue),
              quote?.week_52_low && quote?.week_52_high ? <><span>{currency(quote.week_52_low)}</span><small className="reference">to {currency(quote.week_52_high)}</small></> : '—',
              <span className="stock-sector">{info?.sector ?? '—'}</span>,
              <button className="quiet stock-dividend-action" aria-label={row.security + ' dividend details'} onClick={() => setDividendStock({ security: row.security })}>
                {data.dividends?.[row.security] == null ? 'View / sync' : currency(data.dividends[row.security])}
              </button>,
              dayChange === null ? '—' : <>{stockChange(dayChange)}<small className="reference">{stockChange(dayChange, percentage(dayChange, quote.previous_close))}</small></>],
            expanded: isExpanded,
            details: isExpanded && <HoldingLots holding={row} trades={data.trades} accounts={accounts} edit={edit} />,
            action: <button className="quiet stock-sell-action" onClick={() => setEditor({ newSale: row.security })}>Sell</button>,
          };
        }} />}
      {!showTransactions && showArchived && <StockList toggle={row => toggleSale(row.id)} columns={['Stock', 'Sale date', 'Shares sold', 'Net proceeds', 'FIFO cost', 'Realised P&L']}
        rows={filter(data.sales)} empty="No sales match this view."
        render={row => {
          const isExpanded = expandedSaleId === row.id;
          return {
            key: row.id,
            name: <button type="button" className="stock-disclosure" aria-expanded={isExpanded} onClick={() => toggleSale(row.id)}>
              <span aria-hidden="true">{isExpanded ? '▾' : '▸'}</span>{row.security}
            </button>,
            values: [calendar(row.trade_date), row.quantity, currency(row.proceeds), currency(row.cost), stockChange(row.realised)],
            expanded: isExpanded,
            details: isExpanded && <SaleLots sale={row} />,
            action: <div className="stock-sale-actions">
              <button type="button" className="quiet" aria-expanded={isExpanded} onClick={() => toggleSale(row.id)}>Matched lots</button>
              <button className="quiet" onClick={() => setDividendStock({ security: row.security, until: row.trade_date })}>Dividends</button>
              {edit(row)}
            </div>,
          };
        }} />}
      {showTransactions && <StockList columns={['Stock', 'Trade date', 'Type', 'Shares or ratio', 'Price', 'Total charges', 'Net amount', 'Broker account']}
        rows={filter(data.trades)} empty="No transactions match this view."
        render={row => ({ key: row.id, name: row.security, values: [calendar(row.trade_date), row.type, row.type === 'split' ? row.split_to + ':' + row.split_from : row.quantity,
          currency(row.price), currency(tradeCharges(row)), currency(tradeNet(row)),
          row.broker_account_id ? brokerLabel(accounts.find(account => account.id === row.broker_account_id)) : row.broker || '—'],  action: edit(row) })} />}
    </section>}
    {editor && <StockEditor editor={editor} accounts={accounts} trades={data?.trades ?? []} addAccount={account => setAccounts(previous => [...previous.filter(item => item.id !== account.id), account])} securities={[...new Set((data?.trades ?? []).map(row => row.security))].sort()}
      close={() => setEditor(null)} saved={() => { setEditor(null); setPriceNotice(null); load(); }} />}
    {dividendStock && <DividendDetails stock={dividendStock} bulkSyncing={!!dividendProgress} close={() => setDividendStock(null)} updated={(security, total) => {
      setData(previous => ({ ...previous, dividends: { ...previous.dividends, [security]: total } }));
    }} />}
  </>;
}
