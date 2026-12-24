import { defineTool, z, type AnyToolDefinition } from '@friday/llm';
import { decodeEntities, readPage, safeGet } from './safe-get.js';

async function json(url: string, signal?: AbortSignal): Promise<any> {
  const res = await safeGet(url, { signal, timeoutMs: 10_000 });
  if (res.status >= 400) throw new Error(`The data service answered with error ${res.status}.`);
  return JSON.parse(res.body.toString('utf8'));
}

const OUNCE_GRAMS = 31.1034768;
const METALS: Record<string, string> = { gold: 'GC=F', silver: 'SI=F' };

async function quote(symbol: string, signal?: AbortSignal) {
  const data = await json(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1mo&interval=1d`, signal);
  const r = data.chart?.result?.[0];
  if (typeof r?.meta?.regularMarketPrice !== 'number') throw new Error(`There is no price for ${symbol}.`);
  const closes = (r.timestamp ?? [])
    .map((t: number, i: number) => ({ day: new Date(t * 1000).toISOString().slice(0, 10), close: r.indicators?.quote?.[0]?.close?.[i] }))
    .filter((c: { close: unknown }) => typeof c.close === 'number')
    .map((c: { day: string; close: number }) => ({ day: c.day, close: +c.close.toFixed(2) }));
  return {
    name: r.meta.longName ?? r.meta.shortName ?? symbol,
    symbol,
    price: r.meta.regularMarketPrice as number,
    currency: r.meta.currency as string,
    asOf: new Date(r.meta.regularMarketTime * 1000).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }),
    lastMonth: closes as Array<{ day: string; close: number }>,
  };
}

export async function marketPrice(what: string, signal?: AbortSignal) {
  const metal = METALS[what.trim().toLowerCase()];
  if (metal) {
    const [m, inr] = await Promise.all([quote(metal, signal), quote('INR=X', signal)]);
    const grams = metal === 'GC=F' ? 10 : 1000;
    return {
      name: m.name, internationalPrice: `$${m.price} per ounce`, asOf: m.asOf,
      inRupees: Math.round((m.price * inr.price * grams) / OUNCE_GRAMS), per: `${grams} g`,
      note: 'International price converted to rupees. Shops in India charge more: import duty, GST and making charges come on top.',
    };
  }
  let symbol = what.trim().toUpperCase();
  if (!/^[A-Z0-9^=&-]+(\.[A-Z]{1,3}|=X|=F)$|^\^[A-Z0-9]+$/.test(symbol)) {
    const found = await json(`https://query1.finance.yahoo.com/v1/finance/search?quotesCount=6&newsCount=0&q=${encodeURIComponent(what)}`, signal);
    const quotes: Array<{ symbol: string }> = found.quotes ?? [];
    const best = quotes.find((q) => q.symbol?.endsWith('.NS')) ?? quotes.find((q) => q.symbol);
    if (!best) throw new Error(`I found no share, index or currency called ${what}.`);
    symbol = best.symbol;
  }
  const q = await quote(symbol, signal);
  const before = q.lastMonth.at(-2)?.close;
  const first = q.lastMonth[0]?.close;
  const change = (from?: number) => (from ? `${(((q.price - from) / from) * 100).toFixed(2)}%` : undefined);
  return { ...q, sincePreviousClose: change(before), sinceAMonthAgo: change(first), note: 'Prices can be up to 15 minutes old. This is not advice to buy or sell.' };
}

export async function currencyRate(from: string, to: string, amount: number, signal?: AbortSignal) {
  const data = await json(`https://open.er-api.com/v6/latest/${encodeURIComponent(from.toUpperCase())}`, signal);
  const rate = data.rates?.[to.toUpperCase()];
  if (typeof rate !== 'number') throw new Error('Use three-letter currency codes, such as USD and INR.');
  return { amount, from: from.toUpperCase(), to: to.toUpperCase(), rate, result: +(amount * rate).toFixed(2), updated: data.time_last_update_utc };
}

const AIR: Array<[number, string]> = [[50, 'good'], [100, 'moderate'], [150, 'unhealthy for sensitive people'], [200, 'unhealthy'], [300, 'very unhealthy'], [Infinity, 'hazardous']];

export async function airQuality(place: string, signal?: AbortSignal) {
  const found = await json(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(place)}`, signal);
  const at = found.results?.[0];
  if (!at) throw new Error(`I could not find a place called ${place}.`);
  const { current } = await json(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${at.latitude}&longitude=${at.longitude}&current=pm2_5,pm10,us_aqi&timezone=auto`, signal);
  return {
    place: [at.name, at.admin1].filter(Boolean).join(', '), aqi: current.us_aqi, scale: 'US AQI',
    level: AIR.find(([max]) => current.us_aqi <= max)![1], pm25: current.pm2_5, pm10: current.pm10,
    note: 'A model estimate for the area, so a nearby station can differ. India uses its own AQI scale.',
  };
}

export async function cricketScores(team?: string, signal?: AbortSignal) {
  const res = await safeGet('https://static.cricinfo.com/rss/livescores.xml', { signal, timeoutMs: 10_000 });
  const matches = (res.body.toString('utf8').match(/<item>[\s\S]*?<\/item>/g) ?? []).map((i) =>
    decodeEntities(/<title>([\s\S]*?)<\/title>/.exec(i)?.[1] ?? '').trim(),
  );
  const wanted = team ? matches.filter((m) => m.toLowerCase().includes(team.toLowerCase())) : matches;
  return {
    matches: wanted.slice(0, 15),
    note: wanted.length ? 'The star marks the team batting now.' : `No current match${team ? ` of ${team}` : ''} in the live list. Use web_search for results and schedules.`,
  };
}

const YOUTUBE = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?|shorts\/|live\/)|youtu\.be\/)/i;

export async function digest(url: string, signal?: AbortSignal) {
  if (YOUTUBE.test(url)) {
    const id = /(?:v=|youtu\.be\/|shorts\/|live\/)([\w-]{11})/.exec(url)?.[1];
    if (!id) throw new Error('That is not a link to one video.');
    const html = (await safeGet(`https://www.youtube.com/watch?v=${id}&hl=en`, { signal, maxBytes: 3_000_000 })).body.toString('utf8');
    const field = (name: string) => {
      const raw = new RegExp(`"${name}":"((?:[^"\\\\]|\\\\.){0,20000})"`).exec(html)?.[1];
      return raw ? (JSON.parse(`"${raw}"`) as string) : undefined;
    };
    const title = field('title');
    if (!title) throw new Error('YouTube did not show that video.');
    return {
      kind: 'video', title: /<title>([^<]*)/.exec(html)?.[1]?.replace(/ - YouTube$/, '') ?? title, channel: field('author'),
      minutes: Math.round(Number(field('lengthSeconds') ?? 0) / 60), description: field('shortDescription'),
      note: 'YouTube does not give out the spoken words. Say that this summary comes from the title, description and chapters only. For a full one the user can paste the transcript, or play the video and start meeting notes with "a tab or window".',
    };
  }
  const page = await readPage(url, { signal, maxBytes: 4_000_000, maxChars: 60_000 });
  if (page.status >= 400) throw new Error(`The website answered with error ${page.status}.`);
  return { kind: 'article', url: page.url, title: page.title, text: page.text };
}

export function buildLiveTools(homeCity: string): AnyToolDefinition[] {
  return [
    defineTool({
      name: 'market_price',
      description: 'Current price and last month of a share, index (^NSEI Nifty, ^BSESN Sensex), crypto (BTC-USD), or "gold" and "silver" in rupees. Takes a name or a Yahoo symbol such as RELIANCE.NS.',
      tags: ['web', 'live'], effect: 'read',
      input: z.object({ what: z.string().min(1).max(80) }),
      outbound: ({ what }) => ({ kind: 'query', text: what }),
      run: ({ what }, ctx) => marketPrice(what, ctx.signal),
    }),
    defineTool({
      name: 'currency_convert',
      description: 'Convert money with the rate of today.',
      tags: ['web', 'live'], effect: 'read',
      input: z.object({ from: z.string().length(3), to: z.string().length(3), amount: z.number().positive() }),
      run: ({ from, to, amount }, ctx) => currencyRate(from, to, amount, ctx.signal),
    }),
    defineTool({
      name: 'air_quality',
      description: `Air quality now. ${homeCity ? `Without a place it uses ${homeCity}.` : ''}`,
      tags: ['web', 'live'], effect: 'read',
      input: z.object({ place: z.string().max(80).optional() }),
      outbound: ({ place }) => (place ? { kind: 'query', text: place } : null),
      run: ({ place }, ctx) => {
        if (!place && !homeCity) throw new Error('Which city?');
        return airQuality(place || homeCity, ctx.signal);
      },
    }),
    defineTool({
      name: 'cricket_scores',
      description: 'Cricket matches being played now, with scores. For past results or schedules use web_search.',
      tags: ['web', 'live'], effect: 'read',
      input: z.object({ team: z.string().max(60).optional() }),
      run: ({ team }, ctx) => cricketScores(team, ctx.signal),
    }),
    defineTool({
      name: 'read_link',
      description: 'Get a whole long article, or the details of a YouTube video, from a link the user gave, to sum it up and answer questions about it.',
      tags: ['web'], effect: 'read',
      input: z.object({ url: z.string().url() }),
      outbound: ({ url }) => ({ kind: 'url', text: url }),
      run: ({ url }, ctx) => digest(url, ctx.signal),
    }),
  ];
}
