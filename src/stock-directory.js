const feeds = [
  'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv',
  'https://nsearchives.nseindia.com/emerge/corporates/content/SME_EQUITY_L.csv',
];
const cache = new Map();
const ttl = 6 * 60 * 60 * 1000;
const retryDelay = 5 * 60 * 1000;

function csvFields(line) {
  return Array.from(line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g),
    ([, quoted, plain]) => (quoted?.replaceAll('""', '"') ?? plain).trim());
}

export function parseNseDirectory(csv) {
  const [heading, ...lines] = csv.replace(/^\uFEFF/, '').split(/\r?\n/);
  const fields = csvFields(heading).map(field => field.toUpperCase());
  const symbol = fields.indexOf('SYMBOL');
  const name = fields.findIndex(field => ['NAME OF COMPANY', 'COMPANY NAME'].includes(field));
  const isin = fields.findIndex(field => ['ISIN NUMBER', 'ISIN', 'ISIN CODE'].includes(field));
  if (symbol < 0 || name < 0) throw new Error('The NSE directory format changed.');

  const entries = new Map();
  for (const line of lines) {
    const row = csvFields(line);
    if (!/^[A-Z0-9][A-Z0-9.&_-]{0,29}$/.test(row[symbol] ?? '') || !row[name]) continue;
    entries.set(row[symbol], { symbol: row[symbol], name: row[name], isin: row[isin] ?? '', exchange: 'NSE' });
  }
  if (!entries.size) throw new Error('The NSE directory is empty.');
  return [...entries.values()];
}

async function loadFeed(url) {
  const saved = cache.get(url);
  if (saved && saved.refreshAfter > Date.now()) return saved.entries;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(4500), headers: { Accept: 'text/csv, */*;q=0.1' } });
    if (!response.ok) throw new Error('NSE directory unavailable.');
    const entries = parseNseDirectory(await response.text());
    cache.set(url, { entries, refreshAfter: Date.now() + ttl });
    return entries;
  } catch {
    const entries = saved?.entries ?? [];
    cache.set(url, { entries, refreshAfter: Date.now() + retryDelay });
    return entries;
  }
}

export function matchStockDirectory(entries, query) {
  const term = query.trim().toUpperCase();
  if (term.length < 2 || term.length > 100) return [];
  return entries.filter(item => item.symbol.includes(term) || item.name.toUpperCase().includes(term) || item.isin?.includes(term))
    .sort((a, b) => Number(b.symbol === term) - Number(a.symbol === term) ||
      Number(b.symbol.startsWith(term)) - Number(a.symbol.startsWith(term)) ||
      a.symbol.localeCompare(b.symbol))
    .slice(0, 10);
}

export async function searchNseDirectory(query) {
  if (query.trim().length < 2 || query.length > 100) return [];
  const directories = await Promise.all(feeds.map(loadFeed));
  const distinct = new Map(directories.flat().map(item => [item.symbol, item]));
  return matchStockDirectory([...distinct.values()], query);
}
