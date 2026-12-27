import React, { useEffect, useState } from 'react';
import { api } from './api';
import { FloatingAddButton } from './floating-add-button';
import { useDialog } from './bank-forms';
import { DateField } from './date-field';
import { calendar, daysUntilMaturity, parseDisplayDate, today } from './deposits';
import { fundDecimal, fundGrossAmount, fundScale, fundTradeTypes, isFundSale } from './mutual-funds';
import { StockList } from './stocks-page';

const endpoint = '/api/mutual-funds';
const types = { buy: 'Buy', sip: 'SIP', sell: 'Sell', redemption: 'Redemption', dividend_reinvestment: 'Dividend reinvestment' };
const decimal = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 6 });
const holdingDecimal = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const units = value => decimal.format(value / fundScale);
const nav = value => value == null ? '—' : units(value);
const cash = amount => amount == null ? '—' : rupees.format(amount / 100);
const pnl = (amount, label = cash(amount)) => <span className={amount > 0 ? 'stock-gain' : amount < 0 ? 'stock-loss' : undefined}>{label}</span>;
const sum = (rows, field) => rows.reduce((total, row) => total + row[field], 0);
const chargeFields = ['stamp_duty', 'charges', 'gst'];
const cashFlows = [
  ['units', 'Units', fundScale], ['nav', 'Trade NAV', fundScale], ['amount', 'Gross amount', 100],
  ['stamp_duty', 'Stamp duty', 100, true], ['charges', 'Transaction charges', 100, true], ['gst', 'GST', 100, true],
  ['net_amount', 'Net amount', 100],
];

function FundEditor({ data, trade, preset, close, saved }) {
  const dialog = useDialog();
  const [query, setQuery] = useState('');
  const [directory, setDirectory] = useState(null);
  const [selection, setSelection] = useState(() => data.funds.find(fund => fund.scheme_code === (trade?.scheme_code ?? preset?.fund.scheme_code)));
  const [type, setType] = useState(trade?.type ?? (preset ? 'redemption' : 'buy'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [amountInputs, setAmountInputs] = useState({});
  const activePreset = selection?.scheme_code === preset?.fund.scheme_code ? preset : null;
  const [folio, setFolio] = useState(() => trade?.folio ?? (preset?.folios.length === 1 ? preset.folios[0].folio : null));
  const presetUnits = activePreset && isFundSale(type) ? activePreset.folios.find(item => item.folio === folio)?.units : null;
  const unitInput = amountInputs.units ?? (trade ? String(trade.units / fundScale) : presetUnits ? String(presetUnits / fundScale) : '');
  const holdingUnits = fundDecimal(unitInput, 6);
  const tradeNav = fundDecimal(amountInputs.nav ?? (trade ? String(trade.nav / fundScale) : activePreset?.fund.nav ? String(activePreset.fund.nav / fundScale) : ''), 6);
  const gross = holdingUnits && tradeNav ? fundGrossAmount(holdingUnits, tradeNav) : null;
  const enteredGross = amountInputs.amount ?? (trade ? String(trade.amount / 100) : '');
  const grossForNet = enteredGross ? fundDecimal(enteredGross, 2) : gross;
  const charges = chargeFields.map(key => fundDecimal((amountInputs[key] ?? String((trade?.[key] ?? 0) / 100)) || '0', 2));
  const net = grossForNet == null || charges.includes(null) ? null : grossForNet + (isFundSale(type) ? -1 : 1) * charges.reduce((total, charge) => total + charge, 0);
  const suggested = { amount: gross, net_amount: net };
  useEffect(() => {
    if (selection || query.trim().length < 2) return;
    let active = true;
    const timeout = setTimeout(() => {
      api(endpoint + '/directory?q=' + encodeURIComponent(query.trim()))
        .then(result => { if (active) setDirectory(result); })
        .catch(() => { if (active) setDirectory({ schemes: [], offline: true }); });
    }, 350);
    return () => { active = false; clearTimeout(timeout); };
  }, [query, selection]);

  async function submit(event) {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget));
    for (const [field, amount] of Object.entries(suggested)) {
      if (form[field] === '' && amount != null) form[field] = (amount / 100).toFixed(2);
    }
    setError('');
    setBusy(true);
    try {
      if (!confirmDelete && !selection) throw new Error('Choose a mutual fund scheme.');
      if (!confirmDelete && !data.funds.some(fund => fund.scheme_code === selection.scheme_code)) {
        try {
          await api(endpoint + '/schemes', 'POST', { ...selection, nav: selection.nav == null ? '' : String(selection.nav / fundScale) });
        } catch (err) {
          if (err.status !== 409) throw err;
        }
      }
      await api(endpoint + '/transactions' + (trade ? '/' + trade.id : ''), confirmDelete ? 'DELETE' : trade ? 'PUT' : 'POST',
        confirmDelete ? undefined : { ...form, type, trade_date: parseDisplayDate(form.trade_date), scheme_code: selection.scheme_code }, trade?.record_version);
      saved();
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  }

  const localResults = data.funds.filter(fund => [fund.scheme_name, fund.scheme_code].some(value => value.toLowerCase().includes(query.trim().toLowerCase())));
  const suggestions = directory?.schemes ?? localResults.slice(0, 20);
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={submit} noValidate={confirmDelete}>
      <div className="dialog-head"><h2>{trade ? 'Edit mutual fund transaction' : 'Add mutual fund transaction'}</h2></div>
      {error && <p role="alert" className="error">{error}</p>}
      {confirmDelete ? <p role="alert">Remove this transaction from the ledger? Its previous record will be kept in change history.</p> : <>
        {selection ? <div className="fund-selection"><strong>{selection.scheme_name} · {selection.scheme_code}</strong>
          <button type="button" className="quiet" onClick={() => { setQuery(''); setDirectory(null); setSelection(null); setFolio(null); }}>Change</button>
        </div> : <>
          <label className="fund-search">Scheme<input type="search" placeholder="Search AMFI by name, code or ISIN" value={query}
            onChange={event => { setDirectory(null); setQuery(event.target.value); }} /></label>
          {suggestions.length > 0 && <ul className="fund-results" aria-label="Matching schemes">{suggestions.map(fund => <li key={fund.scheme_code}>
            <button type="button" className="quiet" onClick={() => setSelection(fund)}>{fund.scheme_name} · {fund.scheme_code}</button>
          </li>)}</ul>}
          {directory && !suggestions.length && <p>{directory.offline ? 'AMFI lookup unavailable. You can add a scheme manually.' : 'No schemes match.'}</p>}
        </>}
        <div className="form-grid">
          <label>Transaction type<select value={type} onChange={event => setType(event.target.value)}>{fundTradeTypes.map(value => <option key={value} value={value}>{types[value]}</option>)}</select></label>
          <DateField label="Transaction date" name="trade_date" defaultValue={trade?.trade_date ?? today()} />
          {cashFlows.map(([key, label, divisor, optional]) => <label key={key}>{key === 'net_amount' ? (isFundSale(type) ? 'Net proceeds' : 'Net amount paid') : label}
            <input name={key} inputMode="decimal"
              defaultValue={key === 'units' ? undefined : trade ? trade[key] / divisor : key === 'nav' && activePreset?.fund.nav ? activePreset.fund.nav / divisor : ''}
              value={key === 'units' ? unitInput : undefined}
              placeholder={suggested[key] == null ? undefined : (suggested[key] / 100).toFixed(2)}
              required={!optional && suggested[key] == null}
              onChange={event => setAmountInputs({ ...amountInputs, [key]: event.target.value })} />
          </label>)}
          <label>Folio number{activePreset && isFundSale(type) ?
            <>
            <input type="hidden" name="folio" value={folio ?? ''} />
            <select required value={folio === null ? '' : 'folio:' + folio} onChange={event => {
              setFolio(event.target.value ? event.target.value.slice(6) : null);
              setAmountInputs(previous => ({ ...previous, units: undefined }));
            }}>
              <option value="">Choose a folio</option>
              {activePreset.folios.map(item => <option key={item.folio} value={'folio:' + item.folio}>
                {item.folio || 'No folio recorded'} · {units(item.units)} units
              </option>)}
            </select></> :
            <input name="folio" maxLength="255" value={folio ?? ''} onChange={event => setFolio(event.target.value)} />}
          </label>
          <label>Order ID<input name="order_id" maxLength="255" defaultValue={trade?.order_id} /></label>
          <label className="span">Notes<textarea name="notes" maxLength="1000" rows="2" defaultValue={trade?.notes} /></label>
        </div>
      </>}
      <div className="dialog-actions">
        {trade && !confirmDelete && <button type="button" className="danger" disabled={busy} onClick={() => setConfirmDelete(true)}>Delete</button>}
        <button type="button" className="quiet" disabled={busy} onClick={close}>Cancel</button>
        <button className={confirmDelete ? 'danger' : 'primary'} disabled={busy}>{confirmDelete ? 'Confirm deletion' : 'Save transaction'}</button>
      </div>
    </form>
  </dialog>;
}

function AddFund({ close, saved }) {
  const dialog = useDialog();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget));
    setError('');
    setBusy(true);
    try {
      await api(endpoint + '/schemes', 'POST', { ...form, nav_date: form.nav_date ? parseDisplayDate(form.nav_date) ?? 'invalid' : '' });
      saved(form.scheme_code.trim());
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={submit}>
      <div className="dialog-head"><h2>Add mutual fund scheme</h2></div>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="form-grid">
        <label className="span">Scheme name<input name="scheme_name" maxLength="255" required /></label>
        <label>Scheme code<input name="scheme_code" maxLength="50" required /></label>
        <label>Fund house<input name="fund_house" maxLength="255" /></label>
        <label>Category<input name="category" maxLength="255" /></label>
        <label>Subcategory<input name="sub_category" maxLength="255" /></label>
        <label>Current NAV<input name="nav" inputMode="decimal" /></label>
        <DateField label="NAV date" name="nav_date" required={false} />
      </div>
      <div className="dialog-actions"><button type="button" className="quiet" disabled={busy} onClick={close}>Cancel</button>
        <button className="primary" disabled={busy}>Save scheme</button></div>
    </form>
  </dialog>;
}

const transactionColumns = ['Transaction', 'Date', 'Type', 'Units', 'NAV', 'Gross', 'Net amount'];

function Transactions({ rows, name, edit, showDaysHeld = false }) {
  const date = today();
  return <StockList columns={[...transactionColumns, showDaysHeld ? 'Days Held' : 'Folio']} rows={rows} empty="No transactions match this view." render={trade => {
    const days = daysUntilMaturity(date, trade.trade_date);
    const detail = !showDaysHeld ? trade.folio || '—' : isFundSale(trade.type) ? '—' :
      <span className={'badge ' + (days > 365 ? 'holding-long' : 'holding-short')}>{days} days</span>;
    return {
      key: trade.id, name: name(trade), values: [calendar(trade.trade_date), types[trade.type], units(trade.units), nav(trade.nav), cash(trade.amount), cash(trade.net_amount), detail],
      action: <button type="button" className="quiet" onClick={() => edit({ trade })}>Edit</button>,
    };
  }} />;
}

function SaleLots({ sale, close }) {
  const dialog = useDialog();
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); close(); }}>
    <div className="dialog-head"><h2>Matched acquisitions</h2><button className="quiet" onClick={close}>Close</button></div>
    <p>{sale.fund.scheme_name} · {calendar(sale.trade_date)}</p>
    <ul className="fund-allocations">{sale.allocations.map(lot => <li key={lot.acquisition_id}>
      <strong>{calendar(lot.acquired)} · {units(lot.units)} units</strong>
      <dl><div><dt>Cost</dt><dd>{cash(lot.cost)}</dd></div><div><dt>Proceeds</dt><dd>{cash(lot.proceeds)}</dd></div>
        <div><dt>Realised P/L</dt><dd>{pnl(lot.realised)}</dd></div></dl>
    </li>)}</ul>
  </dialog>;
}

export function MutualFundsPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [view, setView] = useState('Holdings');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(new Set());
  const [editor, setEditor] = useState(null);
  const [adding, setAdding] = useState(false);
  const [sale, setSale] = useState(null);
  async function load() {
    setError('');
    try { setData(await api(endpoint)); }
    catch (err) { setError(err.message); }
  }
  useEffect(() => { load(); }, []);

  async function sync() {
    setSyncing(true);
    setNotice('');
    try {
      const result = await api(endpoint + '/sync-navs', 'POST', {});
      await load();
      setNotice(result.total ? `Synced NAVs for ${result.updated} of ${result.total} held schemes.` : 'No held schemes to sync.');
    } catch (err) { setNotice(err.message); }
    finally { setSyncing(false); }
  }

  function toggle(scheme) {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(scheme.scheme_code)) next.delete(scheme.scheme_code);
      else next.add(scheme.scheme_code);
      return next;
    });
  }

  const funds = new Map((data?.funds ?? []).map(fund => [fund.scheme_code, fund]));
  const matches = code => {
    const fund = funds.get(code);
    return [code, fund?.scheme_name, fund?.fund_house].some(value => value?.toLowerCase().includes(query.trim().toLowerCase()));
  };
  const totalsAvailable = data && !data.issues.length;
  const fullyValued = totalsAvailable && data.holdings.every(row => row.value != null);
  return <>
    <header className="page-head"><div><div className="eyebrow">Personal portfolio</div><h1>Mutual Funds</h1></div>
      <div className="page-actions">
        <button className="quiet" disabled={!data || syncing} onClick={sync}>{syncing ? 'Syncing…' : 'Sync NAVs'}</button>
        <button className="quiet" disabled={!data} onClick={() => setAdding(true)}>＋ Add Scheme</button>
        <FloatingAddButton label="Add Transaction" disabled={!data} onClick={() => setEditor({})} />
      </div>
    </header>
    {error && <div role="alert"><p>{error}</p><button className="quiet" onClick={load}>Try again</button></div>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {!data && !error && <p role="status">Loading mutual funds…</p>}
    {data && <>
      {!!data.issues.length && <div className="notice" role="alert">
        <p>Some folios have redemptions that exceed their recorded units. Correct their transactions before relying on the totals.</p>
        <ul>{data.issues.map(({ scheme_code, folio }) => <li key={JSON.stringify([scheme_code, folio])}>
          {funds.get(scheme_code)?.scheme_name ?? scheme_code} · {folio || 'No folio recorded'}
        </li>)}</ul>
        <button className="quiet" onClick={() => setView('Transactions')}>Review transactions</button>
      </div>}
      <section className="dashboard-card fund-overview" aria-label="Mutual fund portfolio summary"><dl>
        {[
          ['Invested', cash(totalsAvailable ? sum(data.holdings, 'cost') : null)], ['Current value', cash(fullyValued ? sum(data.holdings, 'value') : null)],
          ['Unrealised P/L', pnl(fullyValued ? sum(data.holdings, 'unrealised') : null)],
          ['Realised P/L', pnl(totalsAvailable ? sum(data.sales, 'realised') : null)], ['Schemes held', totalsAvailable ? data.holdings.length : '—'],
        ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl></section>
      <section className="panel" aria-label={view}>
        <div className="panel-head"><div className="stock-views" role="group" aria-label="Mutual fund views">
          {['Holdings', 'Sold History', 'Transactions'].map(tab => <button key={tab} className="quiet" aria-pressed={view === tab} onClick={() => setView(tab)}>{tab}</button>)}
        </div><input type="search" aria-label="Search mutual funds" placeholder="Search scheme or fund house" value={query} onChange={event => setQuery(event.target.value)} /></div>
        {view === 'Holdings' && <StockList toggle={row => toggle(row.fund)} columns={['Scheme', 'Units', 'Avg NAV', 'Current NAV', 'Invested', 'Current value', 'P/L', 'P/L %']}
          rows={data.holdings.filter(row => matches(row.fund.scheme_code))} empty="No open mutual fund holdings match this view."
          render={row => {
            const fund = row.fund;
            const isExpanded = expanded.has(fund.scheme_code);
            return {
              key: fund.scheme_code,
              name: <><button type="button" className="stock-disclosure" aria-expanded={isExpanded} onClick={() => toggle(fund)}>
                <span aria-hidden="true">{isExpanded ? '▾' : '▸'}</span>{fund.scheme_name}</button>
                <small className="reference">{[fund.fund_house, fund.category, fund.scheme_code].filter(Boolean).join(' · ')}</small></>,
              values: [holdingDecimal.format(row.units / fundScale), holdingDecimal.format(row.averageNav),
                <>{nav(fund.nav)}{fund.nav_date && <small className="reference">{calendar(fund.nav_date)}</small>}</>,
                cash(row.cost), cash(row.value), pnl(row.unrealised),
                row.unrealised == null || !row.cost ? '—' : pnl(row.unrealised, (row.unrealised / row.cost * 100).toFixed(2) + '%')],
              expanded: isExpanded,
              details: isExpanded && <section className="stock-lot-details" aria-label="Scheme transactions"><Transactions rows={row.transactions} name={trade => types[trade.type]} edit={setEditor} showDaysHeld /></section>,
              action: <button className="quiet" onClick={() => setEditor({ preset: row })}>Redeem</button>,
            };
          }} />}
        {view === 'Transactions' && <Transactions rows={data.trades.filter(row => matches(row.scheme_code))}
          name={trade => funds.get(trade.scheme_code)?.scheme_name ?? trade.scheme_code} edit={setEditor} />}
        {view === 'Sold History' && <StockList columns={['Scheme', 'Sale date', 'Units sold', 'Sale NAV', 'FIFO cost', 'Net proceeds', 'Realised P/L']}
          rows={data.sales.filter(row => matches(row.scheme_code))} empty="No mutual fund sales match this view."
          render={row => ({ key: row.id, name: row.fund.scheme_name, values: [calendar(row.trade_date), units(row.units), nav(row.nav), cash(row.cost), cash(row.net_amount), pnl(row.realised)],
            action: <button className="quiet" onClick={() => setSale(row)}>Matched lots</button> })} />}
      </section>
    </>}
    {editor && <FundEditor data={data} {...editor} close={() => setEditor(null)} saved={() => { setEditor(null); load(); }} />}
    {adding && <AddFund close={() => setAdding(false)} saved={() => { setAdding(false); load(); }} />}
    {sale && <SaleLots sale={sale} close={() => setSale(null)} />}
  </>;
}
