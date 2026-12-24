import { useRef, useState } from 'react';
import type { CanvasBlock } from '@friday/shared';
import { Icon } from '../icons';
import { useWidth } from './Chart';

const TILE = 256;
const HEIGHT = 330;
type Point = { x: number; y: number };

/** Position in the whole-world picture at a zoom level (Web Mercator). */
function project(lat: number, lon: number, zoom: number): Point {
  const size = TILE * 2 ** zoom;
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return { x: ((lon + 180) / 360) * size, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size };
}

/** Flat map for computers without 3D graphics, or when the 3D map cannot load. */
export function SimpleMap({ block }: { block: Extract<CanvasBlock, { type: 'map' }> }) {
  const [ref, width] = useWidth();
  const { places, route } = block;
  const fit = () => {
    for (let z = 15; z > 1; z--) {
      const p = places.map((a) => project(a.lat, a.lon, z));
      const spread = (k: 'x' | 'y') => Math.max(...p.map((a) => a[k])) - Math.min(...p.map((a) => a[k]));
      if (spread('x') < width - 120 && spread('y') < HEIGHT - 110) return z;
    }
    return 1;
  };
  const [view, setView] = useState<{ zoom: number; dx: number; dy: number } | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const { zoom, dx, dy } = view ?? { zoom: fit(), dx: 0, dy: 0 };
  const points = places.map((p) => project(p.lat, p.lon, zoom));
  const mid = (k: 'x' | 'y') => (Math.max(...points.map((p) => p[k])) + Math.min(...points.map((p) => p[k]))) / 2;
  const left = Math.round(mid('x') - width / 2 + dx);
  const top = Math.round(mid('y') - HEIGHT / 2 + dy);
  const count = 2 ** zoom;
  const tiles: Array<{ tx: number; ty: number }> = [];
  for (let tx = Math.floor(left / TILE); tx * TILE < left + width; tx++) {
    for (let ty = Math.floor(top / TILE); ty * TILE < top + HEIGHT; ty++) if (ty >= 0 && ty < count) tiles.push({ tx, ty });
  }
  const zoomBy = (by: number) => {
    const next = Math.max(2, Math.min(17, zoom + by));
    const f = 2 ** (next - zoom);
    setView({ zoom: next, dx: dx * f, dy: dy * f });
  };
  return (
    <div ref={ref} className="map">
      <div
        className="map-view"
        style={{ height: HEIGHT }}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button, a')) return;
          drag.current = { x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          setView({ zoom, dx: dx - (e.clientX - drag.current.x), dy: dy - (e.clientY - drag.current.y) });
          drag.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        {tiles.map(({ tx, ty }) => (
          <img key={`${zoom}/${tx}/${ty}`} src={`https://tile.openstreetmap.org/${zoom}/${((tx % count) + count) % count}/${ty}.png`} alt="" draggable={false} style={{ left: tx * TILE - left, top: ty * TILE - top }} />
        ))}
        {route && points.length > 1 && (
          <svg width={width} height={HEIGHT} aria-hidden><path d={points.map((p, i) => `${i ? 'L' : 'M'}${p.x - left} ${p.y - top}`).join('')} /></svg>
        )}
        {points.map((p, i) => <b key={i} className="pin" title={places[i].name} style={{ left: p.x - left, top: p.y - top }}>{i + 1}</b>)}
        <div className="zoom">
          <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1)}><Icon name="plus" size={16} /></button>
          <button type="button" aria-label="Zoom out" onClick={() => zoomBy(-1)}><Icon name="minus" size={16} /></button>
        </div>
        <small>© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer noopener">OpenStreetMap</a></small>
      </div>
      <ol className="places">{places.map((p, i) => <li key={i}><b>{i + 1}</b><span>{p.name}{p.note && <small>{p.note}</small>}</span></li>)}</ol>
    </div>
  );
}
