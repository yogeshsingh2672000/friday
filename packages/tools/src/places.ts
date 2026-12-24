import type { PlaceInfo } from '@friday/shared';
import { distanceKm } from './routes.js';
import { safeGet } from './safe-get.js';

const cache = new Map<string, PlaceInfo | null>();

/** Photo and first sentences from Wikipedia, only if the article is about this very place. */
export async function placeInfo(name: string, lat: number, lon: number): Promise<PlaceInfo | null> {
  const key = `${name.toLowerCase()}|${lat.toFixed(1)}|${lon.toFixed(1)}`;
  if (cache.has(key)) return cache.get(key)!;
  const query = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', generator: 'search', gsrsearch: name, gsrlimit: '4',
    prop: 'extracts|pageimages|coordinates|info', exintro: '1', explaintext: '1', exsentences: '3', exlimit: '4',
    piprop: 'thumbnail', pithumbsize: '640', inprop: 'url',
  });
  const res = await safeGet(`https://en.wikipedia.org/w/api.php?${query}`, { timeoutMs: 8000 });
  if (res.status !== 200) throw new Error('No answer from Wikipedia.');
  const pages: any[] = JSON.parse(res.body.toString('utf8')).query?.pages ?? [];
  const page = pages
    .sort((a, b) => a.index - b.index)
    .find((p) => p.coordinates?.[0] && distanceKm({ lat, lon }, { lat: p.coordinates[0].lat, lon: p.coordinates[0].lon }) < 40);
  const info: PlaceInfo | null = page
    ? { title: page.title, text: String(page.extract ?? '').slice(0, 600), image: page.thumbnail?.source ?? null, url: page.fullurl }
    : null;
  if (cache.size > 300) cache.clear();
  cache.set(key, info);
  return info;
}
