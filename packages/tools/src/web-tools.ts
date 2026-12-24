import { defineTool, z, type AnyToolDefinition, type WebResult } from '@friday/llm';
import { decodeEntities, readPage, safeGet } from './safe-get.js';

export type WebSearch = (query: string, signal?: AbortSignal) => Promise<WebResult[]>;

/** Tavily answers in about a second; without its key the LLM provider's own search is used. */
export function tavilySearch(apiKey: string): WebSearch {
  return async (query, signal) => {
    const limit = AbortSignal.timeout(15_000);
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: query.slice(0, 400), max_results: 7 }),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    if (!res.ok) throw new Error(`Web search failed (${res.status}). Check TAVILY_API_KEY in .env.`);
    const data = (await res.json()) as { results: Array<{ title: string; url: string; content: string }> };
    return data.results.map((r) => ({ title: r.title, url: r.url, snippet: r.content.slice(0, 700) }));
  };
}

export interface NewsItem {
  title: string;
  source: string;
  published: string;
}

export async function getNews(topic?: string, limit = 8, signal?: AbortSignal): Promise<NewsItem[]> {
  const region = 'hl=en-IN&gl=IN&ceid=IN:en';
  const url = topic
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&${region}`
    : `https://news.google.com/rss?${region}`;
  const xml = (await safeGet(url, { signal, maxBytes: 2_000_000 })).body.toString('utf8');
  const field = (item: string, tag: string) =>
    decodeEntities(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`).exec(item)?.[1] ?? '');
  return (xml.match(/<item>[\s\S]*?<\/item>/g) ?? []).slice(0, limit).map((item) => {
    const source = field(item, 'source');
    return {
      title: field(item, 'title').replace(` - ${source}`, ''),
      source,
      published: field(item, 'pubDate'),
    };
  });
}

const SKY: Array<[number, string]> = [
  [0, 'clear'], [2, 'partly cloudy'], [3, 'cloudy'], [48, 'foggy'], [57, 'drizzle'], [67, 'rain'],
  [77, 'snow'], [82, 'showers'], [86, 'snow showers'], [99, 'thunderstorms'],
];
const sky = (code: number) => SKY.find(([max]) => code <= max)?.[1] ?? 'unknown';

export async function getWeather(place: string, signal?: AbortSignal) {
  const json = async (url: string) => JSON.parse((await safeGet(url, { signal })).body.toString('utf8'));
  const found = await json(
    `https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(place)}`,
  );
  const at = found.results?.[0];
  if (!at) throw new Error(`I could not find a place called ${place}.`);
  const w = await json(
    `https://api.open-meteo.com/v1/forecast?latitude=${at.latitude}&longitude=${at.longitude}&timezone=auto&forecast_days=3` +
      '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
  );
  return {
    place: [at.name, at.admin1, at.country].filter(Boolean).join(', '),
    now: {
      sky: sky(w.current.weather_code),
      temperature: `${w.current.temperature_2m} °C`,
      feelsLike: `${w.current.apparent_temperature} °C`,
      humidity: `${w.current.relative_humidity_2m}%`,
      wind: `${w.current.wind_speed_10m} km/h`,
    },
    days: w.daily.time.map((day: string, i: number) => ({
      day,
      sky: sky(w.daily.weather_code[i]),
      high: w.daily.temperature_2m_max[i],
      low: w.daily.temperature_2m_min[i],
      rainChance: `${w.daily.precipitation_probability_max[i]}%`,
    })),
  };
}

function links(html: string, base: string): string[] {
  const found = new Set<string>();
  for (const [, href] of html.matchAll(/<a\b[^>]*\bhref=["']([^"'#]+)/gi)) {
    try {
      const url = new URL(decodeEntities(href!), base);
      if (/^https?:$/.test(url.protocol)) found.add(url.href);
    } catch {}
    if (found.size >= 25) break;
  }
  return [...found];
}

export function buildWebTools(search: WebSearch | null, homeCity: string): AnyToolDefinition[] {
  return [
    ...(search
      ? [
          defineTool({
            name: 'web_search',
            description:
              'Search the web for current facts. Returns pages with a short extract. Use it for anything recent or that you are not sure of, and name the source in your answer.',
            tags: ['web'],
            effect: 'read',
            input: z.object({ query: z.string().min(2).max(400) }),
            outbound: ({ query }) => ({ kind: 'query', text: query }),
            run: ({ query }, ctx) => search(query, ctx.signal),
          }),
        ]
      : []),

    defineTool({
      name: 'http_get',
      description: 'Read a public web page or JSON API and return its text. Only opens pages; it cannot fill in or submit anything.',
      tags: ['web'],
      effect: 'read',
      input: z.object({ url: z.string().url() }),
      outbound: ({ url }) => ({ kind: 'url', text: url }),
      run: async ({ url }, ctx) => {
        const page = await readPage(url, { signal: ctx.signal, maxChars: 15_000 });
        return {
          status: page.status,
          url: page.url,
          title: page.title,
          text: page.text,
          links: page.html ? links(page.html, page.url) : [],
        };
      },
    }),

    defineTool({
      name: 'news',
      description: 'Latest news headlines, in general or about a topic.',
      tags: ['web'],
      effect: 'read',
      input: z.object({ topic: z.string().max(100).optional() }),
      outbound: ({ topic }) => (topic ? { kind: 'query', text: topic } : null),
      run: ({ topic }, ctx) => getNews(topic, 8, ctx.signal),
    }),

    defineTool({
      name: 'weather',
      description: `Current weather and a 3-day forecast. ${homeCity ? `Without a place it uses the user's city, ${homeCity}.` : 'Ask for the place if the user has not named one.'}`,
      tags: ['web'],
      effect: 'read',
      input: z.object({ place: z.string().max(80).optional().describe('City name') }),
      outbound: ({ place }) => (place ? { kind: 'query', text: place } : null),
      run: ({ place }, ctx) => {
        const where = place || homeCity;
        if (!where) throw new Error('Which city? Or set FRIDAY_CITY in .env.');
        return getWeather(where, ctx.signal);
      },
    }),
  ];
}
