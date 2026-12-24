export const INR = 'INR';
export const digits = currency => new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
export const money = (minor, currency) => new Intl.NumberFormat(currency === INR ? 'en-IN' : 'en', {
  style: 'currency', currency, currencyDisplay: currency === INR ? 'symbol' : 'code',
}).format(minor / 10 ** digits(currency));
export const today = () => new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date());
export const archived = deposit => Boolean(deposit.matured || deposit.redeemed);
export const status = (deposit, date = today()) => deposit.matured ? 'Matured' : deposit.redeemed ? 'Closed' : deposit.matures <= date ? 'Maturity due' : 'Active';
const day = 86_400_000;
export const daysUntilMaturity = (maturity, date = today()) => Math.max(0, (Date.parse(maturity) - Date.parse(date)) / day);
export const waivesInterest = (opened, now = Date.now()) => Math.ceil((now - Date.parse(opened)) / day) < 365;

export function depositTerms({ opened, matures, principal, payout, interest_waived }) {
  const days = (Date.parse(matures) - Date.parse(opened)) / day;
  if (interest_waived) return { days, interest: 0 };
  if (!Number.isSafeInteger(principal) || !Number.isSafeInteger(payout)) return { days, interest: null };
  return { days, interest: payout - principal };
}
export const calendar = date => new Intl.DateTimeFormat('en-GB', {dateStyle: 'medium', timeZone: 'UTC'}).format(new Date(date));
export function minorUnits(value, currency) {
  const precision = digits(currency);
  const parts = String(value).split('.');
  if (parts.length > 2) return NaN;
  const [whole, fraction = ''] = parts;
  if (!/^\d+$/.test(whole) || !/^\d*$/.test(fraction) || fraction.length > precision) return NaN;
  return Number(whole) * 10 ** precision + Number(fraction.padEnd(precision, '0'));
}

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

export function parseDisplayDate(value) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!match) return '';
  const [, date, month, year] = match;
  const iso = year + '-' + month + '-' + date;
  return validDate(iso) ? iso : '';
}

export const displayDate = iso => iso ? iso.split('-').reverse().join('/') : '';

export const bankKey = name => name.trim().toLowerCase();

export function summarizeBankBalances(accounts) {
  const banks = new Map();
  // The balance endpoint returns one latest record per account.
  for (const { bank, balance, update_date: date } of accounts) {
    const key = bankKey(bank);
    const total = banks.get(key) ?? { bank, balance: 0, earliestDate: date, latestDate: date };
    total.balance += balance;
    if (date < total.earliestDate) total.earliestDate = date;
    if (date > total.latestDate) total.latestDate = date;
    banks.set(key, total);
  }
  return banks;
}
