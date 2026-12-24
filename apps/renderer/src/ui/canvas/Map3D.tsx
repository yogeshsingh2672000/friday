import { useEffect, useRef, useState } from 'react';
import * as maplibre from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { MapLeg, MapLook, MapPlace } from '@friday/shared';
import type { Controller } from '../../lib/controller';
import { onMapMove } from '../../lib/map-bus';
import { signals } from '../../lib/signals';
import { useFridayStore } from '../../lib/state-store';
import { Icon } from '../icons';
import { SERIES } from './Chart';
import type { MapData } from './MapBlock';

maplibre.setWorkerUrl(workerUrl);

const STYLES = 'https://tiles.openfreemap.org/styles';
const LOOKS: Record<MapLook, string> = { dark: 'Dark', satellite: 'Satellite', streets: 'Streets' };
const NO_DAY = '#ffb040';
const dayColor = (day?: number) => (day ? SERIES[(day - 1) % SERIES.length] : NO_DAY);
const MODES: Record<MapLeg['mode'], string> = { walk: 'on foot', drive: 'by car', bus: 'by bus', train: 'by train', boat: 'by boat', flight: 'by plane' };
/** A frame slower than this, on average over a flight, means the extras are too much. */
const SLOW_FRAME_MS = 55;
/** Remembered for the whole visit: hills and buildings were too heavy for this computer. */
let plain = false;

type Style = maplibre.StyleSpecification;

/** Satellite pictures with the place names of the street map on top. */
async function styleFor(look: MapLook): Promise<string | Style> {
  if (look === 'dark') return `${STYLES}/dark`;
  if (look === 'streets') return `${STYLES}/liberty`;
  const style = (await (await fetch(`${STYLES}/liberty`)).json()) as Style;
  return {
    ...style,
    sources: {
      ...style.sources,
      satellite: {
        type: 'raster', tileSize: 256, maxzoom: 14,
        tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg'],
        attribution: '<a href="https://s2maps.eu" target="_blank">Sentinel-2 cloudless</a> by EOX (contains modified Copernicus Sentinel data 2020), CC BY-NC-SA 4.0',
      },
    },
    layers: [{ id: 'satellite', type: 'raster', source: 'satellite' }, ...style.layers.filter((l) => l.type === 'symbol')],
  };
}

function distanceText(leg: MapLeg): string {
  const time = leg.minutes >= 60 ? `${Math.floor(leg.minutes / 60)} h ${leg.minutes % 60 ? `${leg.minutes % 60} min` : ''}`.trim() : `${leg.minutes} min`;
  return `${leg.exact ? '' : 'about '}${leg.km} km, ${time}`;
}

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const bounds = (points: MapPlace[]) => points.reduce((b, p) => b.extend([p.lon, p.lat]), new maplibre.LngLatBounds());

export default function Map3D({ block, controller }: { block: MapData; controller: Controller | null }) {
  const { places, legs } = block;
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<maplibre.Map | null>(null);
  const [ready, setReady] = useState(0);
  const [look, setLook] = useState<MapLook>('dark');
  const [chosen, setChosen] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const tour = useFridayStore((s) => s.tour);
  const data = useRef(block);
  data.current = block;

  if (failed) throw new Error('The 3D map could not start.');

  const overview = (points = data.current.places, ms = 2600) => {
    const m = map.current;
    if (!m || points.length === 0) return;
    const { clientWidth: w, clientHeight: h } = m.getContainer();
    const side = Math.min(70, w / 8);
    const padding = { top: Math.min(80, h / 6), left: side, right: side, bottom: Math.min(110, h / 4) };
    const camera = m.cameraForBounds(bounds(points), { padding, maxZoom: points.length > 1 ? 15 : 14.5 });
    m.flyTo({ ...camera, pitch: plain ? 0 : 38, bearing: 0, duration: calm() ? 0 : ms, essential: true });
  };

  const flyTo = (lat: number, lon: number) => {
    const m = map.current;
    if (!m) return;
    const from = m.getCenter();
    const far = Math.min(1, from.distanceTo(new maplibre.LngLat(lon, lat)) / 400_000);
    m.flyTo({
      center: [lon, lat], zoom: 15.6, pitch: plain ? 0 : 58, bearing: ((lon * 971 + lat * 577) % 70) - 35,
      duration: calm() ? 0 : 2200 + far * 2400, curve: 1.5, essential: true,
    });
  };

  // One map for the life of the block; looks, places and routes are changed on it.
  useEffect(() => {
    const first = data.current.places;
    let m: maplibre.Map;
    try {
      m = new maplibre.Map({
        container: box.current!, style: `${STYLES}/dark`, attributionControl: false, maxPitch: 75,
        center: bounds(first).getCenter(), zoom: calm() ? 5 : 1.6, fadeDuration: 150, canvasContextAttributes: { antialias: false },
      });
    } catch {
      setFailed(true);
      return;
    }
    map.current = m;
    m.addControl(new maplibre.AttributionControl({ compact: true }), 'bottom-left');
    let opened = false;
    m.on('style.load', () => {
      m.setProjection({ type: 'globe' });
      tint(m);
      addExtras(m);
      // Read once, then behind the small "i".
      setTimeout(() => {
        const credit = m.getContainer().querySelector('.maplibregl-ctrl-attrib');
        credit?.classList.remove('maplibregl-compact-show');
        credit?.removeAttribute('open');
      }, 6000);
      setReady((n) => n + 1);
    });
    // As soon as there is a globe to see; waiting for every tile would take seconds.
    let opening: ReturnType<typeof setTimeout> | undefined;
    m.once('style.load', () => {
      opening = setTimeout(() => {
        if (!opened && !useFridayStore.getState().tour) overview(undefined, 3600);
        opened = true;
      }, 700);
    });
    // The styles name a few tiny icons they do not contain.
    m.on('styleimagemissing', ({ id }) => {
      if (!m.hasImage(id)) m.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
    });
    // Without the network there is no style at all, so the simple map is no worse.
    const late = setTimeout(() => !m.isStyleLoaded() && !opened && m.getStyle() === undefined && setFailed(true), 15_000);

    let frames = 0;
    let started = 0;
    m.on('movestart', () => {
      signals.mapMoving = true;
      frames = 0;
      started = performance.now();
    });
    m.on('render', () => frames++);
    m.on('moveend', () => {
      signals.mapMoving = false;
      const took = performance.now() - started;
      if (plain || document.hidden || took < 1500 || frames < 8 || took / frames < SLOW_FRAME_MS) return;
      plain = true;
      removeExtras(m);
    });
    const off = onMapMove((move) => {
      if (move.action === 'overview') {
        setChosen(null);
        overview();
      } else if (move.action === 'look') setLook(move.look);
      else if (move.action === 'days') overview(move.places.map((i) => data.current.places[i]).filter(Boolean), 2200);
      else {
        opened = true;
        const at = data.current.places.findIndex((p) => p.name === move.name);
        setChosen(at >= 0 ? at : null);
        flyTo(move.lat, move.lon);
      }
    });
    return () => {
      off();
      clearTimeout(late);
      clearTimeout(opening);
      signals.mapMoving = false;
      m.remove();
      map.current = null;
    };
  }, []);

  const shownLook = useRef<MapLook>('dark');
  useEffect(() => {
    if (shownLook.current === look) return;
    shownLook.current = look;
    let stale = false;
    styleFor(look).then((s) => !stale && map.current?.setStyle(s, { diff: false }), () => !stale && setLook('dark'));
    return () => {
      stale = true;
    };
  }, [look]);

  useEffect(() => {
    if (map.current && ready) drawLegs(map.current, legs ?? []);
  }, [legs, ready]);

  const where = JSON.stringify(places.map((p) => [p.name, p.day]));
  const drawn = useRef('');
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const pins = data.current.places.map((p, i) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'pin3d';
      el.textContent = String(i + 1);
      el.title = p.name;
      el.setAttribute('aria-label', `${p.name}${p.day ? `, day ${p.day}` : ''}`);
      el.style.setProperty('--day', dayColor(p.day));
      el.onclick = (e) => {
        e.stopPropagation();
        setChosen(i);
        flyTo(p.lat, p.lon);
      };
      return new maplibre.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lon, p.lat]).addTo(m);
    });
    if (drawn.current && drawn.current !== where) {
      setChosen(null);
      overview();
    }
    drawn.current = where;
    return () => pins.forEach((p) => p.remove());
  }, [where]);

  useEffect(() => {
    box.current?.querySelectorAll('.pin3d').forEach((el, i) => el.toggleAttribute('data-on', i === chosen));
  }, [chosen, where]);

  const place = chosen === null ? undefined : places[chosen];
  return (
    <div className="map3d">
      <div ref={box} className="map3d-view" />
      <div className="map3d-tools">
        <div role="group" aria-label="Look of the map">
          {(Object.keys(LOOKS) as MapLook[]).map((l) => (
            <button key={l} type="button" aria-pressed={look === l} onClick={() => setLook(l)}>{LOOKS[l]}</button>
          ))}
        </div>
        <button type="button" className="square" aria-label="Zoom in" title="Zoom in" onClick={() => map.current?.zoomIn()}><Icon name="plus" size={16} /></button>
        <button type="button" className="square" aria-label="Zoom out" title="Zoom out" onClick={() => map.current?.zoomOut()}><Icon name="minus" size={16} /></button>
        <button type="button" className="square" aria-label="Show everything" title="Show everything" onClick={() => { setChosen(null); overview(); }}><Icon name="globe" size={16} /></button>
      </div>
      {place && <PlaceCard key={place.name} place={place} controller={controller} onClose={() => setChosen(null)} />}
      {tour ? (
        <div className="tour" role="group" aria-label="Tour">
          <button type="button" className="square" aria-label="Previous stop" disabled={tour.at === 0} onClick={() => controller?.tour.go(-1)}><Icon name="back" size={16} /></button>
          <button type="button" className="square strong" aria-label={tour.state === 'playing' ? 'Pause the tour' : 'Go on with the tour'} onClick={() => (tour.state === 'playing' ? controller?.tour.pause() : controller?.tour.playNow())}>
            <Icon name={tour.state === 'playing' ? 'pause' : 'play'} size={16} />
          </button>
          <button type="button" className="square" aria-label="Next stop" disabled={tour.at === tour.stops.length - 1} onClick={() => controller?.tour.go(1)}><Icon name="next" size={16} /></button>
          <span><b>{tour.stops[tour.at].name}</b><small>Stop {tour.at + 1} of {tour.stops.length}{tour.state === 'paused' && ', paused'}</small></span>
          <button type="button" className="square" aria-label="End the tour" title="End the tour" onClick={() => controller?.tour.stop()}><Icon name="close" size={16} /></button>
        </div>
      ) : (
        places.length > 1 && (
          <ol className="stops scroll">
            {places.map((p, i) => (
              <li key={i}>
                {i > 0 && legs?.[i - 1] && <small title={legs[i - 1].exact ? '' : 'A straight line, not the exact route'}>{MODES[legs[i - 1].mode]}<br />{distanceText(legs[i - 1])}</small>}
                <button type="button" aria-pressed={i === chosen} onClick={() => { setChosen(i); flyTo(p.lat, p.lon); }}>
                  <i style={{ background: dayColor(p.day) }}>{i + 1}</i>
                  <span>{p.name.split(',')[0]}{p.day && <small>Day {p.day}</small>}</span>
                </button>
              </li>
            ))}
          </ol>
        )
      )}
    </div>
  );
}

function PlaceCard({ place, controller, onClose }: { place: MapPlace; controller: Controller | null; onClose: () => void }) {
  const info = useFridayStore((s) => s.places[place.name]);
  const touring = useFridayStore((s) => s.tour !== null);
  useEffect(() => {
    if (info === undefined) controller?.askPlace(place);
  }, [info, controller, place]);
  return (
    <article className="place">
      {info?.image && <img src={info.image} alt="" />}
      <button type="button" className="square close" aria-label="Close" onClick={onClose}><Icon name="close" size={14} /></button>
      <div>
        <h4>{place.name.split(',')[0]}</h4>
        <p className="meta">{[place.day && `Day ${place.day}`, place.note].filter(Boolean).join(' · ')}</p>
        {!touring && (
          <>
            <p className="about">{info === undefined ? 'Looking it up…' : (info?.text ?? 'No article was found for this place.')}</p>
            <footer>
              <button type="button" className="btn strong" onClick={() => controller?.sendText(`Tell me more about ${place.name}`)}>Tell me more</button>
              {info && <a href={info.url} target="_blank" rel="noreferrer noopener">Wikipedia</a>}
            </footer>
          </>
        )}
      </div>
    </article>
  );
}

function drawLegs(m: maplibre.Map, legs: MapLeg[]): void {
  const data = {
    type: 'FeatureCollection' as const,
    features: legs.map((l) => ({ type: 'Feature' as const, properties: { color: dayColor(l.day), exact: l.exact }, geometry: { type: 'LineString' as const, coordinates: l.line } })),
  };
  const source = m.getSource('legs') as maplibre.GeoJSONSource | undefined;
  if (source) {
    source.setData(data);
    return;
  }
  m.addSource('legs', { type: 'geojson', data });
  const round = { 'line-cap': 'round', 'line-join': 'round' } as const;
  const width = ['interpolate', ['linear'], ['zoom'], 3, 2, 15, 6] as unknown as number;
  m.addLayer({ id: 'legs-edge', type: 'line', source: 'legs', layout: round, filter: ['get', 'exact'], paint: { 'line-color': '#05080d', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 4, 15, 10], 'line-opacity': 0.75 } });
  m.addLayer({ id: 'legs', type: 'line', source: 'legs', layout: round, filter: ['get', 'exact'], paint: { 'line-color': ['get', 'color'], 'line-width': width } });
  m.addLayer({ id: 'legs-rough', type: 'line', source: 'legs', layout: round, filter: ['!', ['get', 'exact']], paint: { 'line-color': ['get', 'color'], 'line-width': width, 'line-dasharray': [0.2, 2.2] } });
}

/** The dark style is grey; Friday is navy. */
function tint(m: maplibre.Map): void {
  if (m.getStyle().sources.satellite || m.getLayer('building-3d')) return;
  if (m.getLayer('background')) m.setPaintProperty('background', 'background-color', '#0e1828');
  if (m.getLayer('water')) m.setPaintProperty('water', 'fill-color', '#0a2a45');
}

function addExtras(m: maplibre.Map): void {
  if (plain) return;
  m.addSource('hills', {
    type: 'raster-dem', encoding: 'terrarium', tileSize: 256, maxzoom: 12,
    tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
    attribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank">Terrain</a>',
  });
  m.setTerrain({ source: 'hills', exaggeration: 1.25 });
  const style = m.getStyle();
  if (!style.sources.openmaptiles || style.layers.some((l) => l.type === 'fill-extrusion')) return;
  const satellite = style.sources.satellite !== undefined;
  m.addLayer({
    id: 'buildings', type: 'fill-extrusion', source: 'openmaptiles', 'source-layer': 'building', minzoom: 14,
    // Outlines around a building that is also there in detail.
    filter: ['!=', ['get', 'hide_3d'], true],
    paint: {
      'fill-extrusion-color': satellite ? '#d8d2c6' : '#25364c', 'fill-extrusion-opacity': satellite ? 0.55 : 0.85,
      'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
    },
  }, style.layers.find((l) => l.type === 'symbol')?.id);
}

function removeExtras(m: maplibre.Map): void {
  m.setTerrain(null);
  for (const l of m.getStyle().layers) if (l.type === 'fill-extrusion') m.removeLayer(l.id);
  if (m.getSource('hills')) m.removeSource('hills');
  m.easeTo({ pitch: 0, duration: 400 });
}
