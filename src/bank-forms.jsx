import React, { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { DateField } from './date-field';
import { calendar, INR, minorUnits, money, parseDisplayDate } from './deposits';

export function useDialog() {
  const dialog = useRef(null);
  useEffect(() => { dialog.current.showModal(); }, []);
  return dialog;
}

export function NewBank({ close, saved }) {
  const dialog = useDialog();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      saved(await api('/api/banks', 'POST', Object.fromEntries(new FormData(event.currentTarget))));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!busy) close(); }} aria-labelledby="new-bank-title">
    <h2 id="new-bank-title">Add New Bank</h2>
    <form onSubmit={submit}>
      <div className="form-grid"><label className="span">Bank Name<input name="name" maxLength="100" placeholder="Enter bank name" required autoFocus /></label></div>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="dialog-actions"><button type="button" className="quiet" disabled={busy} onClick={close}>Cancel</button><button className="primary" disabled={busy}>Add Bank</button></div>
    </form>
  </dialog>;
}

function NewAccount({ bank, close, saved }) {
  const dialog = useDialog();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      saved(await api('/api/bank-accounts', 'POST', { ...data, bank }));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!busy) close(); }} aria-labelledby="new-account-title">
    <h2 id="new-account-title">Add New Account</h2>
    <form onSubmit={submit} aria-label="New bank account">
      <div className="form-grid">
        <label className="span">Bank<input value={bank} readOnly /></label>
        <label className="span">Account Number<input name="account_number" maxLength="255" required autoFocus /></label>
        <label>Account Type (Optional)<input name="account_type" maxLength="255" placeholder="e.g., Savings, Current" /></label>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="dialog-actions"><button type="button" className="quiet" disabled={busy} onClick={close}>Cancel</button><button className="primary" disabled={busy}>Add Account</button></div>
    </form>
  </dialog>;
}

const newRow = () => ({ key: crypto.randomUUID(), bank: '', accountId: '', amount: '' });
const masked = number => '•••• ' + number.slice(-4);

export function BankBalanceEditor({ banks, addBank, close, saved }) {
  const dialog = useDialog();
  const [rows, setRows] = useState(() => [newRow()]);
  const [accounts, setAccounts] = useState([]);
  const [latest, setLatest] = useState([]);
  const [child, setChild] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const [directory, balances] = await Promise.all([api('/api/bank-accounts'), api('/api/bank-balances')]);
      setAccounts(directory);
      setLatest(balances);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load(); }, []);

  function update(key, change) {
    setRows(previous => previous.map(row => row.key === key ? { ...row, ...change } : row));
  }
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const date = parseDisplayDate(new FormData(event.currentTarget).get('update_date'));
    try {
      const balances = rows.map(row => {
        const account = accounts.find(item => String(item.id) === row.accountId);
        if (!account) throw new Error('Choose a bank account for each balance.');
        return { account_id: account.id, balance: minorUnits(row.amount, account.currency) };
      });
      const result = await api('/api/bank-balances', 'POST', { update_date: date, balances });
      saved(result.saved);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return <><dialog ref={dialog} aria-labelledby="bank-balance-title" onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <h2 id="bank-balance-title">Update Bank Balance</h2>
    <form onSubmit={submit}>
      <div className="form-grid"><DateField label="Update Date" name="update_date" /></div>
      {loading && <p role="status">Loading bank accounts…</p>}
      {rows.map((row, index) => {
        const matching = accounts.filter(account => account.bank === row.bank);
        const selected = matching.find(item => String(item.id) === row.accountId);
        return <fieldset key={row.key} disabled={busy || loading}>
          <legend>Bank Balance {index + 1}</legend>
          <div className="form-grid">
            <div className="bank-picker span"><label>Bank<select value={row.bank} onChange={event => update(row.key, { bank: event.target.value, accountId: '' })} required>
              <option value="">Select Bank</option>{banks.map(bank => <option key={bank.name}>{bank.name}</option>)}
            </select></label><button type="button" className="quiet" onClick={() => setChild({ type: 'bank', key: row.key })}>＋ Add Bank</button></div>
            <div className="bank-picker span"><label>Account Number<select value={row.accountId} onChange={event => update(row.key, { accountId: event.target.value })} required disabled={!row.bank}>
              <option value="">Select Account</option>
              {matching.map(account => <option value={account.id} key={account.id}>{masked(account.account_number)} · {account.account_type || 'Account'}</option>)}
            </select></label>{row.bank && <button type="button" className="quiet" onClick={() => setChild({ type: 'account', key: row.key, bank: row.bank })}>＋ Add Account</button>}</div>
            <label>Balance{selected && selected.currency !== INR ? ' (' + selected.currency + ')' : ''}<input inputMode="decimal" value={row.amount} onChange={event => update(row.key, { amount: event.target.value })} required /></label>
            {rows.length > 1 && <div className="remove-balance"><button type="button" className="quiet" onClick={() => setRows(previous => previous.filter(item => item.key !== row.key))}>Remove balance {index + 1}</button></div>}
          </div>
        </fieldset>;
      })}
      <button type="button" className="quiet" disabled={busy || loading || rows.length >= 50} onClick={() => setRows(previous => [...previous, newRow()])}>＋ Add Another Balance</button>
      {error && <p role="alert" className="error">{error}</p>}
      {error && accounts.length === 0 && <button type="button" className="quiet" onClick={load}>Reload accounts</button>}
      <div className="dialog-actions"><button type="button" className="quiet" onClick={close} disabled={busy}>Cancel</button><button className="primary" disabled={busy || loading}>{busy ? 'Saving…' : 'Save Bank Balances'}</button></div>
    </form>
    {latest.length > 0 && <section className="latest-balances"><h2>Latest saved balances</h2><div className="table-scroll"><table>
      <thead><tr><th>Bank and account</th><th>Balance</th><th>As of</th></tr></thead>
      <tbody>{latest.map(item => <tr key={JSON.stringify([item.bank, item.account_number])}><th scope="row">{item.bank} {masked(item.account_number)}</th><td>{money(item.balance, item.currency)}</td><td>{calendar(item.update_date)}</td></tr>)}</tbody>
    </table></div></section>}
  </dialog>
  {child?.type === 'bank' && <NewBank close={() => setChild(null)} saved={item => {
    addBank(item);
    update(child.key, { bank: item.name, accountId: '' });
    setChild(null);
  }} />}
  {child?.type === 'account' && <NewAccount bank={child.bank} close={() => setChild(null)} saved={item => {
    setAccounts(previous => [...previous, item]);
    update(child.key, { accountId: String(item.id) });
    setChild(null);
  }} />}
  </>;
}
