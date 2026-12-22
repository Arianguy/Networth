import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { archived, calendar, daysUntilMaturity, INR, depositTerms, digits, minorUnits, money, parseDisplayDate, today, waivesInterest } from './deposits';
import { api } from './api';
import { DateField } from './date-field';
import { StocksPage } from './stocks-page';
import { IncomeTaxPage } from './income-tax-page';
import { MutualFundsPage } from './mutual-funds-page';
import { BankBalanceEditor, NewBank, useDialog } from './bank-forms';
import './style.css';

const endpoint = '/api/deposits';
const empty = { institution: '', currency: INR, principal: '', rate: '', opened: '', matures: '', payout: '', account_reference: '', notes: '' };

function DepositEditor({ editor, banks, addBank, close, save, remove, transition, busy, error }) {
  const dialog = useDialog();
  const [bank, setBank] = useState(editor.institution);
  const [showBank, setShowBank] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const existing = editor.id;
  const amount = key => existing && editor[key] !== null ? (editor[key] / 10 ** digits(editor.currency)).toFixed(digits(editor.currency)) : '';
  const [preview, setPreview] = useState(() => depositTerms(editor));
  function readForm(form) {
    const data = Object.fromEntries(new FormData(form));
    return { ...data, opened: parseDisplayDate(data.opened), matures: parseDisplayDate(data.matures), principal: minorUnits(data.principal, editor.currency), payout: minorUnits(data.payout, editor.currency), rate: Number(data.rate) };
  }
  function updatePreview(form) {
    const data = readForm(form);
    setPreview(depositTerms({ ...data, interest_waived: editor.interest_waived }));
  }
  const active = existing && !archived(editor);
  const precision = digits(editor.currency);
  const showAmount = value => value == null ? '' : (value / 10 ** precision).toFixed(precision);
  return <><dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form onInput={event => {
      if (['principal', 'payout'].includes(event.target.name)) updatePreview(event.currentTarget);
    }} onSubmit={event => {
      event.preventDefault();
      save(readForm(event.currentTarget));
    }}>
      <div className="dialog-head"><h2>{existing ? 'Edit Fixed Deposit' : 'Add New Fixed Deposit'}</h2><button type="button" className="quiet" aria-label="Close" onClick={close} disabled={busy}>×</button></div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="form-grid">
        <div className="bank-picker"><label>Bank<select name="institution" value={bank} onChange={event => setBank(event.currentTarget.value)} required>
          <option value="">Select Bank</option>
          {bank && !banks.some(item => item.name === bank) && <option value={bank}>{bank}</option>}
          {banks.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select></label><button type="button" className="quiet" onClick={() => setShowBank(true)} disabled={busy}>＋ Add Bank</button></div>
        <label>Account No<input name="account_reference" defaultValue={editor.account_reference ?? ''} placeholder="Account Number" maxLength="100" required /></label>
        <label>Principal Amount<input name="principal" inputMode="decimal" defaultValue={amount('principal')} required /></label>
        <label>Maturity Amount<input name="payout" inputMode="decimal" defaultValue={amount('payout')} required /></label>
        <DateField label="Start Date" name="opened" defaultValue={editor.opened || today()} onDateInput={updatePreview} />
        <DateField label="Maturity Date" name="matures" defaultValue={editor.matures} onDateInput={updatePreview} />
        <label>Term (days)<input value={preview.days > 0 ? preview.days : ''} readOnly /></label>
        <label>Interest Rate (%)<input name="rate" type="number" min="0" max="100" step="any" defaultValue={editor.rate} required /></label>
        <label>Interest Amount<input value={showAmount(preview.interest)} readOnly /></label>
        <label className="span">Notes<textarea name="notes" defaultValue={editor.notes} maxLength="1000" rows="2" /></label>
      </div>
      {confirm && <p role="alert">{
        confirm === 'delete' ? 'Remove this deposit? Its previous record will be kept in change history.' :
        confirm === 'mature' ? 'Mark this deposit as matured and move it to the archive?' :
        waivesInterest(editor.opened) ? 'Closing this deposit now will set its interest to zero.' :
        'Close this deposit and move it to the archive?'
      }</p>}
      <div className="dialog-actions">
        {confirm ? <>
          <button type="button" className="quiet" disabled={busy} onClick={() => setConfirm(null)}>Back</button>
          <button type="button" className={confirm === 'delete' ? 'danger' : 'primary'} disabled={busy} onClick={() => confirm === 'delete' ? remove() : transition(confirm)}>Confirm {confirm === 'mature' ? 'maturity' : confirm === 'delete' ? 'deletion' : 'closure'}</button>
        </> : <>
          {existing && <button type="button" className="danger" disabled={busy} onClick={() => setConfirm('delete')}>Delete</button>}
          {active && <button type="button" className="quiet" disabled={busy} onClick={() => setConfirm('close')}>Close deposit</button>}
          {active && editor.matures <= today() && <button type="button" className="quiet" disabled={busy} onClick={() => setConfirm('mature')}>Mark matured</button>}
          <button type="button" className="quiet" disabled={busy} onClick={close}>Cancel</button>
          <button className="primary" disabled={busy}>{busy ? 'Saving…' : existing ? 'Save Changes' : 'Save Deposit'}</button>
        </>}
      </div>
    </form>
  </dialog>{showBank && <NewBank close={() => setShowBank(false)} saved={item => { addBank(item); setBank(item.name); setShowBank(false); }} />}</>;
}

const displayMoney = (value, currency) => value == null ? '—' : money(value, currency);
const summarize = rows => rows.reduce((totals, row) => {
  const { interest } = depositTerms(row);
  totals.principal += row.principal;
  totals.payout += row.payout ?? 0;
  totals.interest += interest ?? 0;
  totals.unavailable ||= row.payout === null;
  return totals;
}, { principal: 0, payout: 0, interest: 0, unavailable: false });

const totalColumns = [
  ['principal', 'Principal'],
  ['payout', 'Maturity amount'],
  ['interest', 'Total interest'],
];
const bankBalanceColumns = ['Bank balance', 'Total with bank'];
const defaultDepositSort = { field: 'daysBalance', direction: 1 };
const summaryMoney = (amount, currency) => amount == null ? '—' : new Intl.NumberFormat(
  currency === INR ? 'en-IN' : 'en', {
    style: 'currency', currency, currencyDisplay: currency === INR ? 'symbol' : 'code',
    minimumFractionDigits: 0, maximumFractionDigits: 0,
  }).format(amount / 10 ** digits(currency));

const bankKey = name => name.trim().toLowerCase();

function latestBankBalances(accounts) {
  const byBank = Object.groupBy(accounts, row => bankKey(row.bank));
  return Object.values(byBank).flatMap(group => {
    const latestDate = group.reduce((latest, row) => row.update_date > latest ? row.update_date : latest, '');
    return group.filter(row => row.update_date === latestDate);
  });
}

function DepositSearch({ query, setQuery }) {
  const [open, setOpen] = useState(Boolean(query));
  const trigger = useRef(null);
  const input = useRef(null);
  useEffect(() => { if (open) input.current.focus(); }, [open]);
  function close() {
    setQuery('');
    setOpen(false);
    trigger.current.focus();
  }
  return <div className="deposit-search" onKeyDown={event => {
    if (event.key === 'Escape' && open) close();
  }}>
    <button className="quiet deposit-search-button" type="button" ref={trigger}
      aria-label={open ? 'Close deposit search' : 'Search deposits'} aria-expanded={open}
      onClick={() => { if (open) close(); else setOpen(true); }}>
      <span className="deposit-search-icon" aria-hidden="true" />
    </button>
    <input ref={input} hidden={!open} type="search" aria-label="Search deposits" placeholder="Search bank"
      value={query} onChange={event => setQuery(event.target.value)} />
  </div>;
}

function DepositSummary({ rows, showArchived, nextMaturity, query, setQuery, setShowArchived, bankBalances, bankFilter, selectBank }) {
  const currencies = Object.entries(Object.groupBy(rows, row => row.currency));
  const formatTotal = (totals, key, currency) => summaryMoney(key !== 'principal' && totals.unavailable ? null : totals[key], currency);
  const bankRowClass = 'bank-breakdown-row' + (showArchived ? '' : ' bank-breakdown-with-balance');
  return <section className="panel deposit-summary" aria-labelledby="deposit-summary-title">
    <div className="panel-head">
      <h2 id="deposit-summary-title">{showArchived ? 'Archived deposit summary' : 'Active deposit summary'}</h2>
      <div className="deposit-summary-controls">
        <h2 id="deposit-register-title">Total FD : <span className="count">{rows.length}</span></h2>
        <div className="next-maturity">
          <h3>Next maturity</h3>
          {nextMaturity ? <p><strong>{calendar(nextMaturity.matures)}</strong> <span>{nextMaturity.institution}</span></p> : <p>No upcoming maturities</p>}
        </div>
        <DepositSearch query={query} setQuery={setQuery} />
        <label className="archive-switch">
          <span className={!showArchived ? 'current-view' : undefined} aria-hidden="true">Active</span>
          <input type="checkbox" role="switch" aria-label="Show archived deposits" checked={showArchived} onChange={event => setShowArchived(event.target.checked)} />
          <span className={showArchived ? 'current-view' : undefined} aria-hidden="true">Archived</span>
        </label>
      </div>
    </div>
    {currencies.map(([currency, group]) => {
      const total = summarize(group);
      const banks = Object.entries(Object.groupBy(group, row => bankKey(row.institution)))
        .map(([, deposits]) => ({ name: deposits[0].institution, count: deposits.length, totals: summarize(deposits) }))
        .sort((a, b) => a.name.localeCompare(b.name));
      const balances = Object.groupBy(latestBankBalances(bankBalances.filter(row => row.currency === currency)), row => bankKey(row.bank));
      return <div className="deposit-summary-group" key={currency}>
        <dl className="deposit-summary-totals" aria-label={currency + ' totals'}>
          {totalColumns.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{formatTotal(total, key, currency)}</dd></div>)}
        </dl>
        <div className="bank-breakdown">
          <h3>Bank-wise totals{currencies.length > 1 ? ' · ' + currency : ''}</h3>
          <div className="bank-breakdown-rows">
            <div className={bankRowClass + ' bank-breakdown-heading'} aria-hidden="true">
              <span>Bank</span>
              <div className="bank-breakdown-fields">
                {['Deposits', ...totalColumns.map(([, label]) => label), ...(showArchived ? [] : bankBalanceColumns)]
                  .map(label => <span key={label}>{label}</span>)}
              </div>
            </div>
            {banks.map(({ name, count, totals }) => {
              const accounts = balances[bankKey(name)];
              const balance = accounts?.reduce((sum, row) => sum + row.balance, 0);
              return <div className={bankRowClass} key={name}>
                <h4>{name}</h4>
                <dl>
                  <div><dt>Deposits</dt><dd><button type="button" className="deposit-count-button"
                    aria-label={'Filter deposits by ' + name} aria-controls="deposit-register"
                    aria-pressed={bankFilter === bankKey(name)} onClick={() => selectBank(bankKey(name))}>{count}</button></dd></div>
                  {totalColumns.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{formatTotal(totals, key, currency)}</dd></div>)}
                  {!showArchived && <>
                    <div><dt>{bankBalanceColumns[0]}</dt><dd>{summaryMoney(balance, currency)}</dd>
                      {accounts && <small className="reference">{calendar(accounts[0].update_date)}</small>}</div>
                    <div><dt>{bankBalanceColumns[1]}</dt><dd>{summaryMoney(balance == null ? null : totals.principal + balance, currency)}</dd></div>
                  </>}
                </dl>
              </div>;
            })}
          </div>
        </div>
      </div>;
    })}
    {!rows.length && <p className="empty">No deposits to summarize.</p>}
  </section>;
}

const depositSortFields = {
  Institution: 'institution', Principal: 'principal', 'Annual rate': 'rate', 'Start date': 'opened', 'Maturity date': 'matures', 'Days Balance': 'daysBalance',
};

function DepositTable({ rows, edit, sort, setSort, emptyMessage = 'No fixed deposits recorded yet.' }) {
  if (!rows.length) return <div className="empty">{emptyMessage}</div>;
  const date = today();
  const columns = ['Principal', 'Maturity amount', 'Annual rate', 'Start date', 'Maturity date', 'Term', 'Interest', 'Days Balance'];
  const entries = rows.map(row => ({
    row,
    daysBalance: daysUntilMaturity(row.matures, date),
  })).sort((a, b) => {
    const left = sort.field === 'daysBalance' ? a.daysBalance : a.row[sort.field];
    const right = sort.field === 'daysBalance' ? b.daysBalance : b.row[sort.field];
    const order = typeof left === 'number' ? left - right : left.localeCompare(right);
    return sort.direction * order || a.row.matures.localeCompare(b.row.matures);
  }).map(({ row, daysBalance }) => {
    const terms = depositTerms(row);
    return {
      row,
      values: [
        money(row.principal, row.currency), displayMoney(row.payout, row.currency), row.rate + '%',
        calendar(row.opened), calendar(row.matures), terms.days + ' days',
        displayMoney(terms.interest, row.currency),
        <span className={daysBalance <= 10 ? 'badge ' + (daysBalance <= 0 ? 'days-balance-due' : 'matured') : 'stock-gain'}>{daysBalance}</span>,
      ],
    };
  });
  const account = row => row.account_reference && <small className="reference">{row.account_reference}</small>;
  const action = row => <button className="quiet" aria-label={'Edit ' + row.institution} onClick={() => edit(row)}>Edit</button>;

  const header = label => {
    const field = depositSortFields[label];
    const active = sort.field === field;
    return <th key={label} scope="col" aria-sort={active ? (sort.direction === 1 ? 'ascending' : 'descending') : undefined}>
      {field ? <button type="button" className="deposit-sort-button" onClick={() =>
        setSort(previous => ({ field, direction: previous.field === field ? -previous.direction : 1 }))}>
        {label}<span aria-hidden="true">{active ? (sort.direction === 1 ? '↑' : '↓') : '↕'}</span>
      </button> : label}
    </th>;
  };
  return <div className="deposit-display">
    <div className="deposit-card-sort">
      <label>Sort by <select value={sort.field} onChange={event => setSort({ field: event.target.value, direction: 1 })}>
        {Object.entries(depositSortFields).map(([label, field]) => <option key={field} value={field}>{label}</option>)}
      </select></label>
      <button type="button" className="quiet" onClick={() => setSort(previous => ({ ...previous, direction: -previous.direction }))}>
        {sort.direction === 1 ? 'Ascending ↑' : 'Descending ↓'}
      </button>
    </div>
    <div className="table-scroll deposit-table"><table>
      <thead><tr>{['Institution', ...columns].map(header)}<th><span className="sr">Actions</span></th></tr></thead>
      <tbody>{entries.map(({ row, values }) => <tr key={row.id}>
        <th scope="row">{row.institution}{account(row)}</th>
        {values.map((value, index) => <td key={columns[index]}>{value}</td>)}
        <td>{action(row)}</td>
      </tr>)}</tbody>
    </table></div>
    <div className="deposit-cards">
      {entries.map(({ row, values }) => <article key={row.id} className="deposit-card">
        <div className="deposit-card-head"><div><h3>{row.institution}</h3>{account(row)}</div>{action(row)}</div>
        <dl>{columns.map((column, index) => <div key={column}><dt>{column}</dt><dd>{values[index]}</dd></div>)}</dl>
      </article>)}
    </div>
  </div>;
}

const dashboardRupees = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: INR, minimumFractionDigits: 0, maximumFractionDigits: 0,
});

function useDashboardInvestment(endpoint, enabled = true) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  async function load() {
    setError(false);
    try {
      setData(await api(endpoint));
    } catch {
      setError(true);
    }
  }
  useEffect(() => { if (enabled) load(); }, [endpoint, enabled]);
  return { data, error, load };
}

const dashboardMoney = (amount, currency = INR) => currency !== INR ? displayMoney(amount, currency) :
  amount == null ? '—' : dashboardRupees.format(amount / 100);
const changeColor = amount => amount > 0 ? 'stock-gain' : amount < 0 ? 'stock-loss' : undefined;

function DashboardInvestmentCard({ title, resource, className, metrics, empty }) {
  const { data, error, load } = resource;
  return <article className={'dashboard-card ' + className}>
    <h2>{title}</h2>
    {error ? <><p role="alert">Totals are unavailable.</p><button className="quiet" onClick={load}>Try again</button></> :
      !data ? <p role="status">Loading totals…</p> : <>
        <dl>{metrics(data).map(([label, amount, isProfitLoss]) => <div key={label}>
          <dt>{label}</dt>
          <dd className={isProfitLoss ? changeColor(amount) : undefined}>
            {dashboardMoney(amount)}
          </dd>
        </div>)}</dl>
        {data.issues?.length ? <p>Review folio history on the Mutual Funds page.</p> : empty && !data.holdings.length && <p>{empty}</p>}
      </>}
  </article>;
}

const totalOf = (rows, field) => rows.reduce((sum, row) => sum + row[field], 0);
const valuedTotal = (rows, field) => rows.some(row => row[field] == null) ? null : totalOf(rows, field);

const stockMetrics = ({ holdings, sales, dividends }) => [
  ['Invested', totalOf(holdings, 'cost')],
  ['Realised P/L', totalOf(sales, 'realised'), true],
  ['Unrealised P/L', valuedTotal(holdings, 'unrealised'), true],
  ['Dividends', Object.values(dividends).reduce((sum, amount) => sum + amount, 0)],
];

const mutualFundMetrics = ({ holdings, issues }) => [
  ['Investment', issues.length ? null : totalOf(holdings, 'cost')],
  ['Current Value', issues.length ? null : valuedTotal(holdings, 'value')],
  ['P/L', issues.length ? null : valuedTotal(holdings, 'unrealised'), true],
];

function PortfolioAnalytics({ holdings, inr, stocks, funds }) {
  const fundData = funds.data && !funds.data.issues.length ? funds.data : null;
  const stockValue = stocks.data ? valuedTotal(stocks.data.holdings, 'value') : null;
  const fundValue = fundData ? valuedTotal(fundData.holdings, 'value') : null;
  const stockCost = stocks.data ? totalOf(stocks.data.holdings, 'cost') : null;
  const fundCost = fundData ? totalOf(fundData.holdings, 'cost') : null;
  const bankBalance = totalOf(inr.balances, 'balance');
  const assets = [
    { label: 'Fixed deposits', kind: 'deposits', value: inr.totals.principal },
    { label: 'Bank balance', kind: 'cash', value: bankBalance },
    { label: 'Stocks', kind: 'stocks', value: stockCost },
    { label: 'Mutual funds', kind: 'funds', value: fundCost },
  ];
  const complete = stockValue != null && fundValue != null;
  const total = complete ? inr.totals.principal + bankBalance + stockValue + fundValue : null;
  const allocationTotal = assets.every(asset => asset.value != null) ? totalOf(assets, 'value') : null;
  const invested = allocationTotal == null ? null : allocationTotal - bankBalance;
  const formats = new Intl.NumberFormat('en-IN', { style: 'percent', maximumFractionDigits: 1 });
  const date = today();
  const upcoming = holdings.filter(row => row.matures >= date).sort((a, b) => a.matures.localeCompare(b.matures));
  const due = holdings.filter(row => row.matures < date).length;
  const nextYear = upcoming.filter(row => daysUntilMaturity(row.matures, date) <= 365);
  const projected = summarize(nextYear.filter(row => row.currency === INR));
  const returns = [
    { label: 'Stocks', data: stocks.data },
    { label: 'Mutual funds', data: fundData },
  ];
  return <>
    <div className="portfolio-overview">
      <section className="portfolio-hero" aria-labelledby="portfolio-value-heading">
        <h2 id="portfolio-value-heading">Tracked portfolio value <small aria-label="Indian rupees">₹</small></h2>
        <strong className="portfolio-value">{dashboardMoney(total)}</strong>
        <p>{complete ? 'Bank balances, deposit principal and saved market values.' : 'A saved price, NAV or ledger total is unavailable.'}</p>
        <dl><div><dt>Invested capital</dt><dd>{dashboardMoney(invested)}</dd></div>
          <div><dt>Maturing in 12 months</dt><dd>{dashboardMoney(projected.unavailable ? null : projected.payout)}</dd></div></dl>
      </section>
      <section className="dashboard-card portfolio-allocation">
        <h2>Asset allocation at cost <small aria-label="Indian rupees">₹</small></h2>
        <ul>{assets.map(({ label, kind, value }) => <li key={kind}>
          <div><span><i className={'allocation-dot allocation-' + kind} aria-hidden="true" />{label}</span><strong>{dashboardMoney(value)}</strong></div>
          {allocationTotal > 0 && <div className="allocation-share"><progress className={'allocation-' + kind}
            aria-label={label + ' share of the allocation at cost'} value={value} max={allocationTotal} /><span>{formats.format(value / allocationTotal)}</span></div>}
        </li>)}</ul>
      </section>
    </div>
    <div className="portfolio-analytics">
      <section className="dashboard-card portfolio-returns">
        <h2>Investment returns <small aria-label="Indian rupees">₹</small></h2>
        {returns.map(({ label, data }) => {
          const unrealised = data ? valuedTotal(data.holdings, 'unrealised') : null;
          const cost = data ? totalOf(data.holdings, 'cost') : 0;
          const realised = data ? totalOf(data.sales, 'realised') : null;
          return <div className="portfolio-return-row" key={label}>
            <h3>{label}</h3>
            <dl>
              <div><dt>Unrealised P/L</dt><dd className={changeColor(unrealised)}>{dashboardMoney(unrealised)}
                {unrealised != null && cost > 0 && <small>{formats.format(unrealised / cost)}</small>}</dd></div>
              <div><dt>Realised P/L</dt><dd className={changeColor(realised)}>{dashboardMoney(realised)}</dd></div>
            </dl>
          </div>;
        })}
      </section>
      <section className="dashboard-card portfolio-maturities">
        <h2>Upcoming deposit maturities</h2>
        {due > 0 && <p role="status">{due} {due === 1 ? 'deposit is' : 'deposits are'} past maturity and still active.</p>}
        {upcoming.length ? <ul>{upcoming.slice(0, 4).map(row => <li key={row.id}>
          <div><strong>{row.institution}</strong><small>{calendar(row.matures)} · {daysUntilMaturity(row.matures, date)} days</small></div>
          <strong>{dashboardMoney(row.payout, row.currency)}</strong>
        </li>)}</ul> : <p>No upcoming fixed deposit maturities.</p>}
      </section>
    </div>
  </>;
}

function DashboardCards({ holdings, bankBalances }) {
  const stocks = useDashboardInvestment('/api/stocks');
  const funds = useDashboardInvestment('/api/mutual-funds');
  const deposits = Object.groupBy(holdings, row => row.currency);
  const cash = Object.groupBy(bankBalances, row => row.currency);
  const currencies = [...new Set([INR, ...Object.keys(deposits), ...Object.keys(cash)])].sort();
  const cashTotal = rows => rows.reduce((sum, row) => sum + row.balance, 0);
  const groups = currencies.map(currency => {
    const fixed = deposits[currency] ?? [];
    const balances = latestBankBalances(cash[currency] ?? []);
    const totals = summarize(fixed);
    return { currency, fixed, balances, totals };
  });
  const values = (label, group, value) => <div key={label}><dt>{label}</dt><dd>{dashboardMoney(value, group.currency)}</dd></div>;
  return <>
    <PortfolioAnalytics holdings={holdings} inr={groups.find(group => group.currency === INR)} stocks={stocks} funds={funds} />
    <section className="dashboard-breakdown" aria-labelledby="asset-details-heading">
      <h2 id="asset-details-heading">Asset details</h2>
      <div className="dashboard-cards">
    <article className="dashboard-card fixed-deposits-card"><h2>Fixed Deposits</h2>
      {groups.filter(group => group.fixed.length || group.currency === INR).map(group => <div key={group.currency}>
        <dl>
          {values('Principal', group, group.totals.principal)}
          {values('Unrealised interest', group, group.totals.unavailable ? null : group.totals.interest)}
        </dl>
        {!!group.fixed.length && <dl className="dashboard-bank-list">
          {Object.entries(Object.groupBy(group.fixed, row => row.institution)).sort(([a], [b]) => a.localeCompare(b)).map(([bank, rows]) => {
            const totals = summarize(rows);
            return <div key={bank}><dt>{bank}</dt><dd>{dashboardMoney(totals.principal, group.currency)}<span>{dashboardMoney(totals.unavailable ? null : totals.interest, group.currency)} interest</span></dd></div>;
          })}
        </dl>}
      </div>)}
    </article>
    <article className="dashboard-card bank-balance-card"><h2>Bank Balance</h2>
      {groups.filter(group => group.balances.length || group.currency === INR).map(group => <div key={group.currency}>
        <dl>{values('Balance', group, cashTotal(group.balances))}</dl>
        {!!group.balances.length && <dl className="dashboard-bank-list">
          {Object.entries(Object.groupBy(group.balances, row => row.bank)).map(([bank, rows]) => <div key={bank}>
            <dt>{bank}</dt><dd>{dashboardMoney(cashTotal(rows), group.currency)}<span>{calendar(rows[0].update_date)}</span></dd>
          </div>)}
        </dl>}
      </div>)}
      {!bankBalances.length && <p>No bank balances recorded.</p>}
    </article>
    <DashboardInvestmentCard title="Stocks" resource={stocks} className="dashboard-stocks-card" metrics={stockMetrics} />
    <DashboardInvestmentCard title="Mutual Funds" resource={funds} className="dashboard-funds-card"
      metrics={mutualFundMetrics} empty="No mutual fund holdings." />
      </div>
    </section>
  </>;
}

function App() {
  const [page, setPage] = useState(location.pathname);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [banks, setBanks] = useState([]);
  const [bankBalances, setBankBalances] = useState([]);
  const [balanceEditor, setBalanceEditor] = useState(false);
  const [balanceNotice, setBalanceNotice] = useState('');
  const [error, setError] = useState('');
  const [editor, setEditor] = useState(null);
  const [editError, setEditError] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [bankFilter, setBankFilter] = useState('');
  const [depositSort, setDepositSort] = useState(defaultDepositSort);
  const [showArchived, setShowArchived] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const stocks = page === '/stocks';
  const mutualFunds = page === '/mutual-funds';
  const investments = stocks || mutualFunds;
  const incomeTax = page === '/income-tax';
  const taxStocks = useDashboardInvestment('/api/stocks', incomeTax);
  const taxFunds = useDashboardInvestment('/api/mutual-funds', incomeTax);
  const dashboard = !incomeTax && !investments && page !== '/fixed-deposits';
  const refreshVersion = useRef(0);
  async function refresh() {
    const version = ++refreshVersion.current;
    setLoading(true);
    setError('');
    try {
      const [deposits, directory, balances] = await Promise.all([
        api(endpoint), api('/api/banks'), !incomeTax ? api('/api/bank-balances') : [],
      ]);
      if (version !== refreshVersion.current) return;
      setRows(deposits);
      setBanks(directory);
      setBankBalances(balances);
    } catch (err) {
      if (version === refreshVersion.current) setError(err.message);
    } finally {
      if (version === refreshVersion.current) setLoading(false);
    }
  }
  useEffect(() => { if (!investments) refresh(); }, [dashboard, investments, incomeTax]);
  useEffect(() => {
    const pop = () => {
      setPage(location.pathname);
      if (location.pathname === '/fixed-deposits') setDepositSort(defaultDepositSort);
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  function navigate(event, target) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (page !== target) {
      history.pushState({}, '', target);
      if (target === '/fixed-deposits') setDepositSort(defaultDepositSort);
    }
    setPage(target);
  }
  function addBank(item) {
    setBanks(previous => [...previous.filter(bank => bank.name !== item.name), item].sort((a, b) => a.name.localeCompare(b.name)));
  }
  function edit(row) { setEditError(''); setEditor(row); }
  async function mutate(method, data, action) {
    setBusy(true);
    setEditError('');
    try {
      await api(endpoint + (editor.id ? '/' + editor.id + (action ? '/' + action : '') : ''), method, data, editor.record_version);
      setEditor(null);
      await refresh();
    } catch (err) { setEditError(err.message); } finally { setBusy(false); }
  }
  const date = today();
  const holdings = rows.filter(row => !archived(row));
  const upcoming = holdings.filter(row => row.matures > date).slice(0, 5);
  const visible = rows.filter(row => archived(row) === showArchived && row.institution.toLowerCase().includes(query.trim().toLowerCase()));

  return <div className={sidebarCollapsed ? 'layout sidebar-collapsed' : 'layout'}>
    <aside className="sidebar"><div className="sidebar-content">
      <div className="sidebar-header">
        <a className="brand" aria-label="Networth" href="/" onClick={event => navigate(event, '/')}><span aria-hidden="true">◈</span><span className="sidebar-label">Networth</span></a>
        <button className="sidebar-toggle" type="button" aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={sidebarCollapsed} title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => setSidebarCollapsed(value => !value)}>{sidebarCollapsed ? '»' : '«'}</button>
      </div>
      <nav aria-label="Portfolio">
        <a href="/" aria-label="Dashboard" aria-current={dashboard ? 'page' : undefined} onClick={event => navigate(event, '/')}><span className="nav-icon nav-icon-dashboard" aria-hidden="true" /><span className="sidebar-label">Dashboard</span></a>
        <a href="/fixed-deposits" aria-label="Fixed deposits" aria-current={page === '/fixed-deposits' ? 'page' : undefined} onClick={event => navigate(event, '/fixed-deposits')}><span className="nav-icon nav-icon-deposits" aria-hidden="true" /><span className="sidebar-label">Fixed deposits</span></a>
        <a href="/stocks" aria-label="Stocks" aria-current={stocks ? 'page' : undefined} onClick={event => navigate(event, '/stocks')}><span className="nav-icon nav-icon-stocks" aria-hidden="true" /><span className="sidebar-label">Stocks</span></a>
        <a href="/mutual-funds" aria-label="Mutual Funds" aria-current={mutualFunds ? 'page' : undefined} onClick={event => navigate(event, '/mutual-funds')}><span className="nav-icon nav-icon-funds" aria-hidden="true" /><span className="sidebar-label">Mutual Funds</span></a>
        <a href="/income-tax" aria-label="Income Tax" aria-current={incomeTax ? 'page' : undefined} onClick={event => navigate(event, '/income-tax')}><span className="nav-icon nav-icon-tax" aria-hidden="true">₹</span><span className="sidebar-label">Income Tax</span></a>
      </nav>
    </div></aside>
    <main className={dashboard ? 'dashboard-page' : mutualFunds ? 'fixed-deposits-page stocks-page mutual-funds-page' : stocks ? 'fixed-deposits-page stocks-page' : 'fixed-deposits-page'}>
      {stocks ? <StocksPage /> : mutualFunds ? <MutualFundsPage /> : incomeTax ?
        <IncomeTaxPage stocks={taxStocks} funds={taxFunds} deposits={rows} loading={loading} error={error} retry={refresh} /> : <>
      <header className="page-head"><div><div className="eyebrow">Personal portfolio</div><h1>{dashboard ? 'Dashboard' : 'Fixed deposits'}</h1>{!dashboard && <p>Manage deposit terms, maturities, and closures.</p>}</div>
      {!dashboard && <div className="page-actions"><button className="primary" onClick={() => edit(empty)}>＋ Add New Deposit</button>
      <button className="quiet" onClick={() => { setBalanceNotice(''); setBalanceEditor(true); }}>Update Bank Balance</button></div>}</header>
      {!dashboard && balanceNotice && <p className="notice" role="status">{balanceNotice}</p>}
      {loading ? <p className="panel empty" role="status">Loading portfolio…</p> : error ? <div className="panel empty"><p role="alert">{error}</p><button className="quiet" onClick={refresh}>Try again</button></div> : dashboard ? <DashboardCards holdings={holdings} bankBalances={bankBalances} /> : <>
      <DepositSummary rows={visible} bankBalances={bankBalances} bankFilter={bankFilter}
        selectBank={bank => { setQuery(''); setBankFilter(previous => previous === bank ? '' : bank); }}
        showArchived={showArchived} nextMaturity={upcoming[0]}
        query={query} setQuery={value => { setBankFilter(''); setQuery(value); }} setShowArchived={setShowArchived} />
      <section className="panel" id="deposit-register" aria-labelledby="deposit-register-title">
        {bankFilter && <div className="deposit-register-filter">
          <span>Bank: {rows.find(row => bankKey(row.institution) === bankFilter)?.institution ?? bankFilter}</span>
          <button type="button" className="quiet" onClick={() => setBankFilter('')}>Clear bank filter</button>
        </div>}
        <DepositTable rows={visible.filter(row => !bankFilter || bankKey(row.institution) === bankFilter)}
          sort={depositSort} setSort={setDepositSort} edit={edit}
          emptyMessage={bankFilter || query.trim() ? 'No deposits match your search.' : showArchived ? 'No archived deposits.' : 'No active deposits.'} />
      </section></>}
      {editor && <DepositEditor editor={editor} banks={banks} addBank={addBank} close={() => setEditor(null)} save={data => mutate(editor.id ? 'PUT' : 'POST', data)} remove={() => mutate('DELETE')} transition={action => mutate('PUT', undefined, action)} error={editError} busy={busy} />}
      {balanceEditor && <BankBalanceEditor banks={banks} addBank={addBank} close={() => setBalanceEditor(false)} saved={count => {
        setBalanceEditor(false);
        refresh();
        setBalanceNotice(count === 1 ? 'Bank balance saved.' : count + ' bank balances saved.');
      }} />}
      </>}
    </main>
  </div>;
}

createRoot(document.getElementById('root')).render(<App />);
