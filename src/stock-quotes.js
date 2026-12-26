export class QuoteRateLimitError extends Error {}

const nseDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});

function optionalPrice(value) {
  const minor = Math.round(value * 100);
  return Number.isSafeInteger(minor) && minor > 0 && minor <= 1_000_000_000 ? minor : null;
}

export async function requestNseClosingPrices(fetchQuote = fetch) {
  const date = new Date(nseDate.format(new Date()) + 'T00:00:00Z');
  for (let offset = 0; offset < 7; offset++, date.setUTCDate(date.getUTCDate() - 1)) {
    if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue;
    const quote_date = date.toISOString().slice(0, 10);
    const [year, month, day] = quote_date.split('-');
    const url = `https://archives.nseindia.com/products/content/sec_bhavdata_full_${day}${month}${year}.csv`;
    try {
      const response = await fetchQuote(url, { signal: AbortSignal.timeout(8000) });
      if (response.status === 404) continue;
      if (!response.ok) return null;
      const [header, ...rows] = (await response.text()).split(/\r?\n/);
      const columns = header.split(',').map(value => value.trim());
      const indices = ['SYMBOL', 'SERIES', 'DATE1', 'CLOSE_PRICE', 'PREV_CLOSE'].map(name => columns.indexOf(name));
      if (indices.includes(-1)) return null;
      const [symbol, series, session, close, prior] = indices;
      const reportDate = new Intl.DateTimeFormat('en-GB', {
        day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC',
      }).format(date).replaceAll(' ', '-').replace('Sept', 'Sep');
      const quotes = new Map();
      for (const row of rows) {
        const fields = row.split(',');
        const security = fields[symbol]?.trim();
        if (!security || fields[series]?.trim() !== 'EQ' || fields[session]?.trim() !== reportDate) continue;
        const price = optionalPrice(fields[close]);
        if (price !== null) quotes.set(security, {
          security, price, quote_date, previous_close: optionalPrice(fields[prior]), source: 'nse-close',
        });
      }
      if (quotes.size) return quotes;
    } catch {
      return null;
    }
  }
  return null;
}

export async function requestStockQuote(security, exchange, fetchQuote = fetch, { fallback = true } = {}) {
  const suffixes = exchange === 'BSE' ? ['.BO', '.NS'] : ['.NS', '.BO'];
  for (const suffix of suffixes) {
    const symbol = security + suffix;
    const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol);
    try {
      const response = await fetchQuote(url, { signal: AbortSignal.timeout(4500), headers: { Accept: 'application/json' } });
      if (response.status === 429) {
        const closing = fallback && exchange === 'NSE' ? (await requestNseClosingPrices(fetchQuote))?.get(security) : null;
        if (closing) return closing;
        throw new QuoteRateLimitError(fallback ? 'Yahoo Finance rate limited the sync. No fallback price was available. Saved prices are still shown.' : 'Yahoo Finance returned HTTP 429.');
      }
      if (!response.ok) continue;
      const meta = (await response.json()).chart?.result?.[0]?.meta;
      if (meta?.symbol !== symbol || meta.currency !== 'INR') continue;
      const price = Math.round(meta.regularMarketPrice * 100);
      const timestamp = meta.regularMarketTime;
      if (Number.isSafeInteger(price) && price > 0 && price <= 1_000_000_000 &&
        Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp <= Date.now() / 1000 + 300) {
        return {
          security, price, quote_date: nseDate.format(new Date(timestamp * 1000)),
          previous_close: optionalPrice(meta.previousClose ?? meta.chartPreviousClose),
          week_52_low: optionalPrice(meta.fiftyTwoWeekLow),
          week_52_high: optionalPrice(meta.fiftyTwoWeekHigh),
        };
      }
    } catch (error) {
      if (error instanceof QuoteRateLimitError) throw error;
    }
  }
  return null;
}

export async function requestStockDividends(security, exchange, fromDate, throughDate, fetchQuote = fetch) {
  const suffixes = exchange === 'BSE' ? ['.BO', '.NS'] : ['.NS', '.BO'];
  for (const suffix of suffixes) {
    const symbol = security + suffix;
    const url = new URL('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol));
    url.search = new URLSearchParams({
      period1: String(Date.parse(fromDate + 'T00:00:00+05:30') / 1000),
      period2: String(Date.parse(throughDate + 'T00:00:00+05:30') / 1000 + 86400),
      interval: '1d',
      events: 'div',
    });
    try {
      const response = await fetchQuote(url, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } });
      if (response.status === 429) throw new QuoteRateLimitError('Yahoo Finance rate limited the sync. Try again later.');
      if (!response.ok) continue;
      const result = (await response.json()).chart?.result?.[0];
      if (result?.meta?.symbol !== symbol || result.meta.currency !== 'INR') continue;
      const events = new Map();
      for (const event of Object.values(result.events?.dividends ?? {})) {
        if (!Number.isSafeInteger(event.date) || event.date <= 0 || event.date > Date.now() / 1000 + 86400) continue;
        const ex_date = nseDate.format(new Date(event.date * 1000));
        const amount = Math.round(event.amount * 1_000_000);
        if (ex_date < fromDate || ex_date > throughDate || !Number.isSafeInteger(amount) || amount <= 0 || amount > 1_000_000_000_000) continue;
        events.set(ex_date, (events.get(ex_date) ?? 0) + amount);
      }
      return [...events].map(([ex_date, amount_micros]) => ({ ex_date, amount_micros }));
    } catch (error) {
      if (error instanceof QuoteRateLimitError) throw error;
    }
  }
  return null;
}
