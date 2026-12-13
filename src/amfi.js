import { validDate } from './deposits.js';
import { fundDecimal } from './mutual-funds.js';

const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const reportUrl = 'https://portal.amfiindia.com/spages/NAVAll.txt';

export async function amfiSchemes(matches, limit = Infinity) {
  const response = await fetch(reportUrl, { signal: AbortSignal.timeout(12000) });
  if (!response.ok || !response.body) throw new Error('AMFI report unavailable.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const result = [];
  let pending = '';
  let category = '';
  let fundHouse = '';
  let read = 0;
  try {
    for (let chunk = await reader.read(); ; chunk = await reader.read()) {
      read += chunk.value?.length ?? 0;
      if (read > 8_000_000) throw new Error('AMFI report exceeds size limit.');
      const lines = (pending + (chunk.value ?? '')).split('\n');
      pending = chunk.done ? '' : lines.pop();
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        const columns = line.split(';').map(part => part.trim());
        const [code, isin, reinvestmentIsin, name] = columns;
        if (/^(Open|Close) Ended Schemes|^Interval (Fund|Schemes)/i.test(line)) {
          category = /\((.*)\)/.exec(line)?.[1] ?? line;
          fundHouse = '';
        } else if (!line.includes(';')) {
          fundHouse = line;
        }
        if (!/^\d{5,10}$/.test(code) || !name) continue;
        const [price, published] = columns.slice(-2);
        const plan = columns.length >= 8 ? columns.slice(4, 6).filter(Boolean) : [];
        const schemeName = [name, ...plan.filter(part => !name.toLowerCase().includes(part.toLowerCase()))].join(' · ');
        const [day, month, year] = (published ?? '').split('-');
        const date = year + '-' + String(months.indexOf(month) + 1).padStart(2, '0') + '-' + (day ?? '').padStart(2, '0');
        const nav = fundDecimal(price, 6);
        const [group, subcategory = ''] = category.split(/\s*-\s*/, 2);
        const hasNav = nav > 0 && validDate(date);
        const scheme = { scheme_code: code, scheme_name: schemeName, fund_house: fundHouse, category: group, sub_category: subcategory, isin, reinvestment_isin: reinvestmentIsin, nav: hasNav ? nav : null, nav_date: hasNav ? date : null };
        if (matches(scheme)) result.push(scheme);
        if (result.length >= limit) return result;
      }
      if (chunk.done) return result;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
