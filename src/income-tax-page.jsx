import React, { useState } from 'react';
import { calendar, INR, minorUnits, money, today } from './deposits';
import { financialYear, financialYearLabel, firstTaxReportYear, fixedDepositInterest, equityGains, estimatePortfolioTax, newRegimeSlabs, taxRateYear } from './income-tax';

const displayMoney = amount => money(amount, INR);
const slabMoney = new Intl.NumberFormat('en-IN', { style: 'currency', currency: INR, maximumFractionDigits: 0 });
const valueRow = (label, amount) => <div><dt>{label}</dt><dd>{displayMoney(amount)}</dd></div>;

export function IncomeTaxPage({ deposits, loading, error, retry, stocks, funds }) {
  const [year, setYear] = useState(firstTaxReportYear);
  const [resident, setResident] = useState(false);
  const [dividendsByYear, setDividendsByYear] = useState({});
  const dividendInput = dividendsByYear[year] ?? '';
  const [otherIncome, setOtherIncome] = useState('');
  const taxableFds = resident;
  const inrDeposits = deposits.filter(deposit => deposit.currency === INR);
  const lastYear = inrDeposits.reduce((latest, deposit) => Math.max(latest, financialYear(deposit.matures)),
    Math.max(firstTaxReportYear, financialYear(today())));
  const years = Array.from({ length: lastYear - firstTaxReportYear + 1 }, (_, index) => firstTaxReportYear + index);
  const byBank = new Map();
  let unavailable = 0;
  for (const deposit of inrDeposits) {
    if (deposit.matures <= `${year}-04-01` || deposit.opened >= `${year + 1}-04-01`) continue;
    const interest = fixedDepositInterest(deposit, year);
    if (interest == null) unavailable++;
    else if (interest !== 0) byBank.set(deposit.institution, (byBank.get(deposit.institution) ?? 0) + interest);
  }
  const total = [...byBank.values()].reduce((sum, amount) => sum + amount, 0);

  const stockGains = equityGains(stocks.data?.sales ?? [], year);
  const fundGains = equityGains(funds.data?.sales ?? [], year, true);
  const review = [...new Set([...stockGains.review, ...fundGains.review])];
  const pending = loading || (!stocks.data && !stocks.error) || (!funds.data && !funds.error);
  const incomplete = Boolean(error || stocks.error || funds.error || review.length || funds.data?.issues?.length ||
    (taxableFds && (unavailable || deposits.some(deposit => deposit.currency !== INR &&
      deposit.matures > `${year}-04-01` && deposit.opened < `${year + 1}-04-01`))));
  const extra = otherIncome ? minorUnits(otherIncome, INR) : 0;
  const dividend = dividendInput ? minorUnits(dividendInput, INR) : 0;
  const validIncome = [extra, dividend].every(amount => Number.isSafeInteger(amount) && amount >= 0);
  const estimate = pending || incomplete || !validIncome ? null : estimatePortfolioTax({
    ordinary: extra,
    fdInterest: total,
    short: stockGains.short + fundGains.short,
    long: stockGains.long + fundGains.long,
    resident,
    dividend,
  });

  return <>
    <header className="page-head">
      <div><h1>Income Tax</h1><p>{calendar(`${year}-04-01`)} – {calendar(`${year + 1}-03-31`)}</p></div>
      <label className="tax-year">Financial year
        <select value={year} onChange={event => setYear(Number(event.target.value))}>
          {years.map(option => <option key={option} value={option}>{financialYearLabel(option)}</option>)}
        </select>
      </label>
      <label className="archive-switch">
        <span className={!resident ? 'current-view' : undefined}>NRI</span>
        <input type="checkbox" role="switch" aria-label="Resident tax profile" checked={resident}
          onChange={event => setResident(event.target.checked)} />
        <span className={resident ? 'current-view' : undefined}>Resident</span>
      </label>
    </header>
    <div className="tax-sections">
    {error ? <div className="panel empty"><p role="alert">{error}</p><button className="quiet" onClick={retry}>Try again</button></div> :
      loading ? <p className="panel empty" role="status">Loading fixed deposits…</p> :
        <section className="dashboard-card" aria-labelledby="tax-fd-heading">
          <h2 id="tax-fd-heading">{resident ? 'Fixed deposit interest' : 'NRE fixed deposit interest'}</h2>
          <dl>{valueRow('Estimated interest for the year', total)}
            {valueRow('FD interest included in taxable income', taxableFds ? total : 0)}
          </dl>
          {byBank.size > 0 && <dl className="dashboard-bank-list">
            {[...byBank].sort(([a], [b]) => a.localeCompare(b)).map(([bank, amount]) =>
              <div key={bank}><dt>{bank}</dt><dd>{money(amount, INR)}</dd></div>)}
          </dl>}
          <p>Interest is spread evenly across the recorded term by calendar day. Use bank interest statements for filing.</p>
          {unavailable > 0 && <p>Interest is unavailable for {unavailable} {unavailable === 1 ? 'deposit' : 'deposits'} due to missing payout or early-closure details.</p>}
        </section>}
      {[['Stocks sold', stocks, stockGains], ['Mutual funds redeemed', funds, fundGains]].map(([label, resource, gains]) =>
        <section className="dashboard-card" key={label}>
          <h2>{label}{!resident && ' · NRO'}</h2>
          {resource.error ? <><p role="alert">Sales are unavailable.</p><button className="quiet" onClick={resource.load}>Try again</button></> :
            !resource.data ? <p role="status">Loading sales…</p> : <dl>
              {valueRow('Short-term equity gain / loss', gains.short)}
              {valueRow('Long-term equity gain / loss', gains.long)}
            </dl>}
        </section>)}
      <section className="dashboard-card">
        <h2>Estimated Indian income tax</h2>
        <label className="tax-year">Gross Indian share dividends (₹)
          <input inputMode="decimal" value={dividendInput} placeholder="0.00" aria-describedby="tax-dividend-help"
            onChange={event => {
              const value = event.target.value;
              setDividendsByYear(previous => ({ ...previous, [year]: value }));
            }} />
          <small id="tax-dividend-help">Enter the amount on your broker statement for this financial year, before TDS.</small>
        </label>
        <label className="tax-year">Other taxable income at slab rates (₹)
          <input inputMode="decimal" value={otherIncome} placeholder="0.00" onChange={event => setOtherIncome(event.target.value)} />
        </label>
        {year !== taxRateYear && <p>Projection using FY 2026–27 rates.</p>}
        {review.length > 0 && <p>Tax treatment or acquisition cost needs review for {review.join(', ')}.</p>}
        {pending ? <p role="status">Loading income…</p> :
          incomplete ? <p>A tax total requires complete income records and verified tax treatment.</p> :
          !validIncome ? <p>Enter valid non-negative rupee amounts for dividends and other income.</p> :
          <dl>
            {valueRow('Tax at new-regime slab rates', estimate.slabTax)}
            {!resident && valueRow('Dividend tax at 20%', estimate.dividendTax)}
            {valueRow('Short-term equity tax at 20%', estimate.shortTax)}
            {valueRow('Long-term equity tax at 12.5% above the shared ₹1,25,000 allowance', estimate.longTax)}
            {estimate.rebate > 0 && valueRow('Resident rebate', -estimate.rebate)}
            {estimate.surcharge > 0 && valueRow('Surcharge', estimate.surcharge)}
            {estimate.surchargeRelief > 0 && valueRow('Surcharge marginal relief', -estimate.surchargeRelief)}
            {valueRow('Health and education cess', estimate.cess)}
            {valueRow('Estimated tax before TDS and other credits', estimate.total)}
          </dl>}
        {!resident && <p>NRI mode treats the recorded INR FDs as eligible NRE deposits and excludes their interest from taxable income. Realised gains and losses from NRO stock sales and mutual fund redemptions feed into the estimate. Equity calculations use recorded FIFO amounts and assume applicable STT. Treaty relief, carried-forward losses and other special-rate income require separate review.</p>}
        <div className="tax-slab-reference">
          <div className="tax-slab-head">
            <h3>New-regime tax slabs · {financialYearLabel(taxRateYear)}</h3>
            <span>Ordinary slab tax</span>
          </div>
          {!resident && estimate?.dividendTax > 0 && <p className="tax-slab-note">
            Dividend tax at 20% on {displayMoney(dividend)} is <strong>{displayMoney(estimate.dividendTax)}</strong>.
            {estimate.slabAmounts.every(amount => amount === 0) && ' No income falls into the ordinary slabs.'}
          </p>}
          <dl>{newRegimeSlabs.map(({ lower, upper, rate }, index) => {
            const range = lower === 0 ? 'Up to ' + slabMoney.format(upper / 100) :
              upper === Infinity ? 'Above ' + slabMoney.format(lower / 100) :
              slabMoney.format(lower / 100) + '–' + slabMoney.format(upper / 100);
            return <div key={lower}>
              <dt>{range} <span className="tax-slab-rate">{rate}%</span></dt>
              <dd>{estimate ? <>
                <strong>{displayMoney(estimate.slabTaxes[index])}</strong>
                {rate > 0 && estimate.slabAmounts[index] > 0 &&
                  <small>{displayMoney(estimate.slabAmounts[index])} × {rate}%</small>}
              </> : '—'}</dd>
            </div>;
          })}</dl>
        </div>
      </section>
    </div>
  </>;
}
