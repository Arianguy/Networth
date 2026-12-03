import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { archived, calendar, daysUntilMaturity, INR, depositTerms, digits, minorUnits, money, parseDisplayDate, today, waivesInterest } from './deposits';
import { api } from './api';
import { DateField } from './date-field';
import { StocksPage } from './stocks-page';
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
        confirm === 'delete' ? 'Permanently delete this deposit?' :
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

function DepositSummary({ rows, showArchived, nextMaturity }) {
  const currencies = Object.entries(Object.groupBy(rows, row => row.currency));
  const formatTotal = (totals, key, currency) => displayMoney(key !== 'principal' && totals.unavailable ? null : totals[key], currency);
  return <section className="panel deposit-summary" aria-labelledby="deposit-summary-title">
    <div className="panel-head">
      <h2 id="deposit-summary-title">{showArchived ? 'Archived deposit summary' : 'Active deposit summary'}</h2>
      <div className="next-maturity">
        <h3>Next maturity</h3>
        {nextMaturity ? <p><strong>{calendar(nextMaturity.matures)}</strong> <span>{nextMaturity.institution}</span></p> : <p>No upcoming maturities</p>}
      </div>
    </div>
    {currencies.map(([currency, group]) => {
      const total = summarize(group);
      const banks = Object.entries(Object.groupBy(group, row => row.institution.trim().toLowerCase()))
        .map(([, deposits]) => ({ name: deposits[0].institution, count: deposits.length, totals: summarize(deposits) }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return <div className="deposit-summary-group" key={currency}>
        <dl className="deposit-summary-totals" aria-label={currency + ' totals'}>
          {totalColumns.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{formatTotal(total, key, currency)}</dd></div>)}
        </dl>
        <div className="bank-breakdown">
          <h3>Bank-wise totals{currencies.length > 1 ? ' · ' + currency : ''}</h3>
          <div className="bank-breakdown-rows">
            {banks.map(({ name, count, totals }) => <div className="bank-breakdown-row" key={name}>
              <h4>{name}</h4>
              <dl><div><dt>Deposits</dt><dd>{count}</dd></div>{totalColumns.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{formatTotal(totals, key, currency)}</dd></div>)}</dl>
            </div>)}
          </div>
        </div>
      </div>;
    })}
    {!rows.length && <p className="empty">No deposits to summarize.</p>}
  </section>;
}

function DepositTable({ rows, edit, emptyMessage = 'No fixed deposits recorded yet.' }) {
  if (!rows.length) return <div className="empty">{emptyMessage}</div>;
  const date = today();
  const columns = ['Principal', 'Maturity amount', 'Annual rate', 'Start date', 'Maturity date', 'Term', 'Interest', 'Days remaining'];
  const entries = rows.map(row => {
    const terms = depositTerms(row);
    return {
      row,
      values: [
        money(row.principal, row.currency), displayMoney(row.payout, row.currency), row.rate + '%',
        calendar(row.opened), calendar(row.matures), terms.days + ' days',
        displayMoney(terms.interest, row.currency),
        daysUntilMaturity(row.matures, date),
      ],
    };
  });
  const account = row => row.account_reference && <small className="reference">{row.account_reference}</small>;
  const action = row => <button className="quiet" aria-label={'Edit ' + row.institution} onClick={() => edit(row)}>Edit</button>;

  return <div className="deposit-display">
    <div className="table-scroll deposit-table"><table>
      <thead><tr><th>Institution</th>{columns.map(column => <th key={column}>{column}</th>)}<th><span className="sr">Actions</span></th></tr></thead>
      <tbody>{entries.map(({ row, values }) => <tr key={row.id}>
        <th scope="row">{row.institution}{account(row)}</th>
        {values.map((value, index) => <td key={columns[index]}>{value}</td>)}
        <td>{action(row)}</td>
      </tr>)}</tbody>
    </table></div>
    <div className="deposit-cards">
      {entries.map(({ row, values }) => <article key={row.id} className="deposit-card">
        <div className="deposit-card-head"><div><h3>{row.institution}</h3>{account(row)}</div></div>
        <dl>{columns.map((column, index) => <div key={column}><dt>{column}</dt><dd>{values[index]}</dd></div>)}</dl>
        <div className="deposit-card-actions">{action(row)}</div>
      </article>)}
    </div>
  </div>;
}

function DashboardCards({ holdings, bankBalances }) {
  const deposits = Object.groupBy(holdings, row => row.currency);
  const cash = Object.groupBy(bankBalances, row => row.currency);
  const currencies = [...new Set([INR, ...Object.keys(deposits), ...Object.keys(cash)])].sort();
  const cashTotal = rows => rows.reduce((sum, row) => sum + row.balance, 0);
  const groups = currencies.map(currency => {
    const fixed = deposits[currency] ?? [];
    const balances = cash[currency] ?? [];
    const totals = summarize(fixed);
    return { currency, fixed, balances, totals, principalNet: totals.principal + cashTotal(balances) };
  });
  const values = (label, group, value) => <div key={label}><dt>{label}</dt><dd>{displayMoney(value, group.currency)}</dd></div>;
  return <section className="dashboard-cards" aria-label="Portfolio summary">
    <article className="dashboard-card net-worth-card"><h2>Net Worth</h2>
      {groups.map(group => <dl key={group.currency}>
        {values('Principal net', group, group.principalNet)}
        {values('Unrealised net', group, group.totals.unavailable ? null : group.totals.interest)}
      </dl>)}
    </article>
    <article className="dashboard-card fixed-deposits-card"><h2>Fixed Deposits</h2>
      {groups.filter(group => group.fixed.length || group.currency === INR).map(group => <div key={group.currency}>
        <dl>
          {values('Principal', group, group.totals.principal)}
          {values('Unrealised interest', group, group.totals.unavailable ? null : group.totals.interest)}
        </dl>
        {!!group.fixed.length && <dl className="dashboard-bank-list">
          {Object.entries(Object.groupBy(group.fixed, row => row.institution)).sort(([a], [b]) => a.localeCompare(b)).map(([bank, rows]) => {
            const totals = summarize(rows);
            return <div key={bank}><dt>{bank}</dt><dd>{money(totals.principal, group.currency)}<span>{displayMoney(totals.unavailable ? null : totals.interest, group.currency)} interest</span></dd></div>;
          })}
        </dl>}
      </div>)}
    </article>
    <article className="dashboard-card bank-balance-card"><h2>Bank Balance</h2>
      {groups.filter(group => group.balances.length || group.currency === INR).map(group => <div key={group.currency}>
        <dl>{values('Balance', group, cashTotal(group.balances))}</dl>
        {!!group.balances.length && <dl className="dashboard-bank-list">
          {Object.entries(Object.groupBy(group.balances, row => row.bank)).map(([bank, rows]) => values(bank, group, cashTotal(rows)))}
        </dl>}
      </div>)}
      {!bankBalances.length && <p>No bank balances recorded.</p>}
    </article>
  </section>;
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
  const [showArchived, setShowArchived] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const stocks = page === '/stocks';
  const dashboard = !stocks && page !== '/fixed-deposits';
  const refreshVersion = useRef(0);
  async function refresh() {
    const version = ++refreshVersion.current;
    setLoading(true);
    setError('');
    try {
      const [deposits, directory, balances] = await Promise.all([
        api(endpoint), api('/api/banks'), dashboard ? api('/api/bank-balances?as_of=' + today()) : [],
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
  useEffect(() => { if (!stocks) refresh(); }, [dashboard, stocks]);
  useEffect(() => {
    const pop = () => setPage(location.pathname);
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  function navigate(event, target) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (page !== target) history.pushState({}, '', target);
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
      await api(endpoint + (editor.id ? '/' + editor.id + (action ? '/' + action : '') : ''), method, data);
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
        <a href="/fixed-deposits" aria-label="Fixed deposits" aria-current={!stocks && !dashboard ? 'page' : undefined} onClick={event => navigate(event, '/fixed-deposits')}><span className="nav-icon nav-icon-deposits" aria-hidden="true" /><span className="sidebar-label">Fixed deposits</span></a>
        <a href="/stocks" aria-label="Stocks" aria-current={stocks ? 'page' : undefined} onClick={event => navigate(event, '/stocks')}><span className="nav-icon nav-icon-stocks" aria-hidden="true" /><span className="sidebar-label">Stocks</span></a>
      </nav>
    </div></aside>
    <main className={dashboard ? 'dashboard-page' : 'fixed-deposits-page'}>
      {stocks ? <StocksPage /> : <>
      <header className="page-head"><div><div className="eyebrow">Personal portfolio</div><h1>{dashboard ? 'Dashboard' : 'Fixed deposits'}</h1>{!dashboard && <p>Manage deposit terms, maturities, and closures.</p>}</div>
      {!dashboard && <div className="page-actions"><button className="primary" onClick={() => edit(empty)}>＋ Add New Deposit</button>
      <button className="quiet" onClick={() => { setBalanceNotice(''); setBalanceEditor(true); }}>Update Bank Balance</button></div>}</header>
      {!dashboard && balanceNotice && <p className="notice" role="status">{balanceNotice}</p>}
      {loading ? <p className="panel empty" role="status">Loading portfolio…</p> : error ? <div className="panel empty"><p role="alert">{error}</p><button className="quiet" onClick={refresh}>Try again</button></div> : dashboard ? <DashboardCards holdings={holdings} bankBalances={bankBalances} /> : <>
      <DepositSummary rows={visible} showArchived={showArchived} nextMaturity={upcoming[0]} />
      <section className="panel">
        <div className="panel-head"><h2>Deposit register <span className="count">{visible.length}</span></h2><div className="filters">
          <input type="search" aria-label="Search deposits" placeholder="Search bank" value={query} onChange={event => setQuery(event.target.value)} />
          <label className="archive-switch">
            <span className={!showArchived ? 'current-view' : undefined} aria-hidden="true">Active</span>
            <input type="checkbox" role="switch" aria-label="Show archived deposits" checked={showArchived} onChange={event => setShowArchived(event.target.checked)} />
            <span className={showArchived ? 'current-view' : undefined} aria-hidden="true">Archived</span>
          </label>
        </div></div>
        <DepositTable rows={visible} edit={edit} emptyMessage={query.trim() ? 'No deposits match your search.' : showArchived ? 'No archived deposits.' : 'No active deposits.'} />
      </section></>}
      {editor && <DepositEditor editor={editor} banks={banks} addBank={addBank} close={() => setEditor(null)} save={data => mutate(editor.id ? 'PUT' : 'POST', data)} remove={() => mutate('DELETE')} transition={action => mutate('PUT', undefined, action)} error={editError} busy={busy} />}
      {balanceEditor && <BankBalanceEditor banks={banks} addBank={addBank} close={() => setBalanceEditor(false)} saved={count => {
        setBalanceEditor(false);
        setBalanceNotice(count === 1 ? 'Bank balance saved.' : count + ' bank balances saved.');
      }} />}
      </>}
    </main>
  </div>;
}

createRoot(document.getElementById('root')).render(<App />);
