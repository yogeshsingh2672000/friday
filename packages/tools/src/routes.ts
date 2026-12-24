import type { MapLeg, TravelMode } from '@friday/shared';
import { safeGet } from './safe-get.js';

export interface Stop {
  lat: number;
  lon: number;
  day?: number;
  by?: TravelMode;
}

const rad = Math.PI / 180;

export function distanceKm(a: Stop, b: Stop): number {
  const s = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(Math.min(1, s)));
}

/** The shortest way over the globe, which looks like an arc on a map. */
function arc(a: Stop, b: Stop): Array<[number, number]> {
  const d = distanceKm(a, b) / 6371;
  if (d < 1e-6) return [[a.lon, a.lat], [b.lon, b.lat]];
  const points: Array<[number, number]> = [];
  let last = a.lon;
  for (let i = 0; i <= 48; i++) {
    const [p, q] = [Math.sin((1 - i / 48) * d) / Math.sin(d), Math.sin((i / 48) * d) / Math.sin(d)];
    const x = p * Math.cos(a.lat * rad) * Math.cos(a.lon * rad) + q * Math.cos(b.lat * rad) * Math.cos(b.lon * rad);
    const y = p * Math.cos(a.lat * rad) * Math.sin(a.lon * rad) + q * Math.cos(b.lat * rad) * Math.sin(b.lon * rad);
    const z = p * Math.sin(a.lat * rad) + q * Math.sin(b.lat * rad);
    let lon = Math.atan2(y, x) / rad;
    // Keep going past the date line instead of jumping back around the world.
    while (lon - last > 180) lon -= 360;
    while (lon - last < -180) lon += 360;
    last = lon;
    points.push([+lon.toFixed(4), +(Math.atan2(z, Math.hypot(x, y)) / rad).toFixed(4)]);
  }
  return points;
}

const SPEED: Record<TravelMode, number> = { walk: 4.5, drive: 50, bus: 40, train: 110, boat: 30, flight: 750 };

export function guessMode(km: number): TravelMode {
  return km < 2.5 ? 'walk' : km < 450 ? 'drive' : 'flight';
}

export type FetchJson = (url: string) => Promise<any>;
const fetchJson: FetchJson = async (url) => {
  const res = await safeGet(url, { timeoutMs: 6000, maxBytes: 3_000_000 });
  if (res.status !== 200) throw new Error(`routes: ${res.status}`);
  return JSON.parse(res.body.toString('utf8'));
};

/** The service asks for at most one request a second. */
const GAP_MS = 1100;
const MAX_REQUESTS = 5;

/**
 * Ways between stops: along real roads and paths where one goes on foot or by
 * road, as a plain line otherwise. Anything not found in time is a plain line.
 */
export async function findLegs(stops: Stop[], limitMs = 6500, get: FetchJson = fetchJson): Promise<MapLeg[]> {
  const until = Date.now() + limitMs;
  const legs: MapLeg[] = stops.slice(1).map((to, i) => {
    const from = stops[i]!;
    const km = distanceKm(from, to);
    const mode = to.by ?? guessMode(km);
    const real = km * (mode === 'flight' ? 1 : 1.25);
    return { mode, line: arc(from, to), km: real, minutes: Math.round((real / SPEED[mode]) * 60 + (mode === 'flight' ? 40 : 0)), exact: false, ...(to.day && { day: to.day }) };
  });
  const profile = (m: TravelMode) => (m === 'walk' ? 'foot' : m === 'drive' || m === 'bus' ? 'car' : null);
  let requests = 0;
  for (let i = 0; i < legs.length; ) {
    const kind = profile(legs[i]!.mode);
    let end = i + 1;
    if (!kind) {
      i = end;
      continue;
    }
    while (end < legs.length && profile(legs[end]!.mode) === kind) end++;
    if (requests >= MAX_REQUESTS || Date.now() > until - 500) break;
    if (requests++ > 0) await new Promise((r) => setTimeout(r, GAP_MS));
    const path = stops.slice(i, end + 1).map((s) => `${s.lon.toFixed(5)},${s.lat.toFixed(5)}`).join(';');
    try {
      const url = `https://routing.openstreetmap.de/routed-${kind}/route/v1/driving/${path}?overview=false&steps=true&geometries=geojson`;
      const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('late')), Math.max(300, until - Date.now())).unref());
      const data = await Promise.race([get(url), late]);
      const found = data.routes?.[0]?.legs ?? [];
      for (let k = i; k < end; k++) {
        const leg = found[k - i];
        const line: Array<[number, number]> = (leg?.steps ?? []).flatMap((s: any) => s.geometry?.coordinates ?? []);
        if (line.length < 2) continue;
        legs[k] = { ...legs[k]!, line: thin(line), km: leg.distance / 1000, minutes: Math.max(1, Math.round(leg.duration / 60)), exact: true };
      }
    } catch {}
    i = end;
  }
  return legs.map((l) => ({ ...l, km: +l.km.toFixed(l.km < 10 ? 1 : 0) }));
}

function thin(line: Array<[number, number]>, max = 400): Array<[number, number]> {
  const step = Math.max(1, Math.ceil(line.length / max));
  return line.filter((_, i) => i % step === 0 || i === line.length - 1).map(([x, y]) => [+x.toFixed(5), +y.toFixed(5)]);
}
