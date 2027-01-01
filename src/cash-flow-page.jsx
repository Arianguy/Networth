import React, { useState } from 'react';
import { bankKey, calendar, depositTerms, INR, money } from './deposits';
import { cashFlow } from './cash-flow';
import { summarizeFixedDepositInterest } from './income-tax';

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const amount = value => value == null ? '—' : rupees.format(value / 100);
const palette = ['#cb799c', '#609bd5', '#ffba72', '#9982cc', '#46a695', '#c29f46'];
const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumSignificantDigits: 2 });
const axis = value => '₹' + compact.format(value / 100);
const horizons = [12, 24, 36];
const periods = [
  { id: 'rolling', label: 'From today', description: 'From today' },
  { id: 'calendar', label: 'Jan–Dec', description: 'Calendar year, January to December' },
  { id: 'financial', label: 'Apr–Mar', description: 'Indian financial year, April to March' },
];

function Maturities({ title, rows, total, colors, overdue }) {
  return <section className={'dashboard-card flow-list' + (overdue ? ' flow-late' : '')}>
    <h2>{title} <span>{amount(total)}</span></h2>
    {rows.length ? <>
      <div className="flow-row flow-head"><span>Bank</span><span>Maturity date</span><span>Principal</span><span>Maturity amount</span></div>
      {rows.map(row => <div className="flow-row" key={row.id}>
        <strong><i style={{background: colors.get(bankKey(row.institution))}} />{row.institution}
          {row.account_reference && <small>•••• {row.account_reference.slice(-4)}</small>}
        </strong>
        <span>{calendar(row.matures)}</span><strong>{amount(row.principal)}</strong><strong>{amount(row.payout)}</strong>
      </div>)}
    </> : <p>No maturities this month.</p>}
  </section>;
}

export function CashFlowPage({ deposits, date }) {
  const [monthCount, setMonthCount] = useState(horizons[0]);
  const [periodIndex, setPeriodIndex] = useState(0);
  const period = periods[periodIndex];
  const rolling = period.id === 'rolling';
  const showFinancialYearInterest = period.id === 'financial';
  const { months, banks, due, next30, next90, late, overdue, missing } = cashFlow(deposits, date, monthCount, period.id);
  const [selected, select] = useState(null);
  const current = months.find(m => m.key === selected) ?? months.find(m => m.rows.length) ?? months[0];
  const colors = new Map(banks.map(([key], i) => [key, palette[i] ?? 'hsl(' + i * 137.5 + ' 48% 55%)']));
  const peak = Math.max(...months.map(m => m.total));
  const unit = 10 ** Math.floor(Math.log10(Math.max(100, peak / 4)));
  const step = Math.max(1, Math.ceil(peak / 4 / unit)) * unit;
  const last = months.at(-1);
  const first = months[0];
  const chartPeriods = horizons.filter(end => end <= months.length).map(end => {
    const chartMonths = months.slice(end - 12, end);
    const start = chartMonths[0];
    const finish = chartMonths.at(-1);
    const startLabel = rolling && end === 12 ? calendar(date) : `${start.label} ${start.year}`;
    return {
      key: start.key,
      months: chartMonths,
      label: `${startLabel} – ${finish.label} ${finish.year}`,
      total: chartMonths.reduce((sum, month) => sum + month.total, 0),
      interest: chartMonths.flatMap(month => month.rows)
        .reduce((sum, deposit) => sum + (depositTerms(deposit).interest ?? 0), 0),
      financialYearInterest: showFinancialYearInterest ? summarizeFixedDepositInterest(deposits, start.year).total : 0,
    };
  });
  const yearLabel = period.id === 'financial'
    ? `${monthCount === 12 ? 'FY' : 'FYs'} ${first.year}–${String(last.year).slice(-2)}`
    : monthCount === 12 ? String(first.year) : `${first.year}–${last.year}`;
  return <>
    <header className="page-head flow-page-head">
      <div><div className="eyebrow">Personal portfolio</div><h1>{rolling ? `${monthCount}-month cash-flow calendar` : `Cash-flow calendar · ${yearLabel}`}</h1></div>
      <div className="flow-period-controls">
        <div className="flow-options" role="group" aria-label="Calendar view">
          {periods.map((option, index) => <button key={option.id} type="button"
            aria-label={option.description} aria-pressed={periodIndex === index}
            onClick={() => setPeriodIndex(index)}>{option.label}</button>)}
        </div>
        <div className="flow-options" role="group" aria-label="Forecast period">
          {horizons.map(value => <button key={value} type="button"
            aria-label={value + ' months'} aria-pressed={monthCount === value}
            onClick={() => setMonthCount(value)}>{value} mo</button>)}
        </div>
      </div>
    </header>
    <div className="flow">
      <div className="flow-metrics">
        {[[rolling ? `Due in ${monthCount} months` : `Maturities in ${yearLabel}`, due], ['Next 30 days', next30], ['Next 90 days', next90]].map(([label, value]) =>
          <section className="dashboard-card" key={label}><span>{label}</span><strong>{amount(value)}</strong></section>)}
      </div>
      {!!missing && <p role="status">Missing maturity amounts ({missing}) are excluded from totals and bars.</p>}
      <section className="dashboard-card">
        <h2>FD maturity payouts by bank</h2>
        <p>{rolling ? calendar(date) : `1 ${first.label} ${first.year}`} – {rolling ? '' : '31 '}{last.label} {last.year} · Select a month to see its deposits.</p>
        {chartPeriods.map(chart => (
          <div key={chart.key}>
            {months.length > 12 && <h3 className="flow-chart-period">{chart.label}</h3>}
            <div className="flow-chart">
              <div className="flow-axis" aria-hidden="true">{[4,3,2,1,0].map(n => <span key={n}>{axis(step * n)}</span>)}</div>
              <div className="flow-bars">
                {chart.months.map(m => <button key={m.key} aria-pressed={current === m} onClick={() => select(m.key)}
                  title={m.label + ' ' + m.year + ' · ' + amount(m.total)}
                  aria-label={m.label + ' ' + m.year + ', ' + amount(m.total)}>
                  <span className="flow-plot">
                    <span className="flow-stack" style={{height: m.total / (4 * step) * 100 + '%'}}>
                      {banks.map(([key]) => m.amounts.get(key) > 0 &&
                        <span key={key} style={{height: m.amounts.get(key) / m.total * 100 + '%', background: colors.get(key)}} />)}
                      {m.total > 0 && <span className="flow-bar-total">{compact.format(m.total / 100)}</span>}
                    </span>
                  </span>
                  <span>{m.label === 'Sept' ? 'Sep' : m.label}</span>
                </button>)}
              </div>
            </div>
          </div>
        ))}
        <div className="flow-legend">{banks.map(([key, name]) => <span key={key}><i style={{background: colors.get(key)}}/>{name}</span>)}</div>
        {!months.some(month => month.rows.length) && <p>No upcoming INR maturities in this period.</p>}
      </section>
      <div className="flow-details" aria-live="polite">
        <Maturities title={current.label + ' ' + current.year + ' maturities'} rows={current.rows} total={current.total} colors={colors}/>
        <section className="dashboard-card flow-period-totals">
          <h2>Maturity totals by period</h2>
          <table aria-label="Maturity totals by period">
            <thead><tr>
              <th scope="col">Period</th><th scope="col">Maturity amount</th><th scope="col">Interest at maturity</th>
              {showFinancialYearInterest && <th scope="col">Estimated FY interest</th>}
            </tr></thead>
            <tbody>
              {chartPeriods.map(period => <tr key={period.key}>
                <th scope="row">{period.label}</th><td>{amount(period.total)}</td><td>{amount(period.interest)}</td>
                {showFinancialYearInterest && <td>{money(period.financialYearInterest, INR)}</td>}
              </tr>)}
            </tbody>
            {chartPeriods.length > 1 && <tfoot><tr>
              <th scope="row">Total</th><td>{amount(due)}</td>
              <td>{amount(chartPeriods.reduce((sum, period) => sum + period.interest, 0))}</td>
              {showFinancialYearInterest && <td>{money(chartPeriods.reduce((sum, period) => sum + period.financialYearInterest, 0), INR)}</td>}
            </tr></tfoot>}
          </table>
          {showFinancialYearInterest && <p>Estimated FY interest is allocated by day and matches the Income Tax page for the same financial year.</p>}
        </section>
        {overdue.length > 0 && <Maturities title="Overdue deposits" rows={overdue} total={late} colors={colors} overdue/>}
      </div>
    </div>
  </>;
}
