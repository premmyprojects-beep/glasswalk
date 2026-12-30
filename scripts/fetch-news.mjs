// Collects what is trending and the top headlines for each country into news.json. Run by the scheduled workflow.
import { readFile, writeFile } from 'node:fs/promises';

const COUNTRIES = { CA: 'Canada', US: 'United States', NG: 'Nigeria' };
// Google's front page for Nigeria is thin and full of grant adverts, so its national news is used instead.
const SECTION = { NG: '/headlines/section/topic/NATION' };
/** Trends include stories in other languages, which an English voice can't read. */
const english = s => !/\p{L}*[^\p{ASCII}‘’“”–—…₦£€é]\p{L}*/u.test(s) && !/\b(de|da|do|la|il|el|los|las|que|dalla|une?|der|und|les|des|sul|del|y|e)\b/.test(s);
const [out = 'site/news.json', previousUrl] = process.argv.slice(2);

const decode = s => s.replace(/^<!\[CDATA\[|\]\]>$/g, '').replace(/&(#x?[\da-f]+|\w+);/gi, (m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1))
    : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e] ?? m).trim();
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`)); return m ? decode(m[1]) : ''; };
const link = s => (/^https:\/\//.test(s) ? s : '');
export const items = xml => [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => m[1]);

export const parseTrends = xml => items(xml).map(i => {
  const n = i.match(/<ht:news_item>([\s\S]*?)<\/ht:news_item>/)?.[1] ?? '';
  return { topic: tag(i, 'title'), searches: tag(i, 'ht:approx_traffic'), title: tag(n, 'ht:news_item_title'), source: tag(n, 'ht:news_item_source'), url: link(tag(n, 'ht:news_item_url')) };
}).filter(t => t.title && english(t.title)).slice(0, 6);

export const parseTop = xml => items(xml).slice(0, 6).map(i => {
  const source = tag(i, 'source'), title = tag(i, 'title');
  return { title: source && title.endsWith(` - ${source}`) ? title.slice(0, -source.length - 3) : title, source, url: link(tag(i, 'link')) };
}).filter(t => t.title);

async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.text();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // A feed that fails keeps its last good stories, so one bad day never empties the briefing.
  const old = await (previousUrl ? get(previousUrl) : readFile(out, 'utf8')).then(JSON.parse).catch(() => null);
  const news = { countries: {} };
  let failed = 0;
  for (const [code, name] of Object.entries(COUNTRIES)) {
    const now = new Date().toISOString(), last = old?.countries?.[code];
    const fresh = async (key, url, parse) => {
      try { const list = parse(await get(url)); if (list.length) return { at: now, list }; throw new Error(`${url}: no stories`); }
      catch (e) { failed++; console.error(String(e)); return last?.[key] ?? { at: null, list: [] }; }
    };
    news.countries[code] = {
      name,
      trending: await fresh('trending', `https://trends.google.com/trending/rss?geo=${code}`, parseTrends),
      top: await fresh('top', `https://news.google.com/rss${SECTION[code] ?? ''}?hl=en-${code}&gl=${code}&ceid=${code}:en`, parseTop),
    };
  }
  await writeFile(out, JSON.stringify(news, null, 1));
  console.log(`Wrote ${out}; ${failed} of 6 feeds failed`);
}
