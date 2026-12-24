import type { CalcName } from './money.js';

export type TravelMode = 'walk' | 'drive' | 'bus' | 'train' | 'boat' | 'flight';

export interface MapPlace {
  name: string;
  note?: string;
  lat: number;
  lon: number;
  day?: number;
  /** How one gets here from the place before. */
  by?: TravelMode;
}

/** The way from one place to the next. */
export interface MapLeg {
  mode: TravelMode;
  /** Longitude and latitude. */
  line: Array<[number, number]>;
  km: number;
  minutes: number;
  /** False for a plain line drawn because the real way is not known. */
  exact: boolean;
  day?: number;
}

export type MapLook = 'dark' | 'satellite' | 'streets';

export type MapCommand =
  | { action: 'go'; name: string; lat: number; lon: number }
  | { action: 'overview' }
  | { action: 'look'; look: MapLook }
  | { action: 'pause_tour' }
  | { action: 'continue_tour' }
  | { action: 'stop_tour' }
  | { action: 'tour'; stops: TourStop[] };

export interface TourStop {
  name: string;
  lat: number;
  lon: number;
  say: string;
}

export interface PlaceInfo {
  title: string;
  text: string;
  image: string | null;
  url: string;
}

export interface Question {
  question: string;
  options: Array<{ label: string; detail?: string }>;
  /** More than one option may be chosen. */
  many?: boolean;
}

/** One piece of a canvas. The same shapes are drawn by the renderer and written by the model. */
export type CanvasBlock = { id: string; title?: string } & (
  | { type: 'text'; text: string }
  | { type: 'table'; columns: string[]; rows: string[][]; best?: string }
  | {
      type: 'chart';
      kind: 'line' | 'bar' | 'pie';
      labels: string[];
      series: Array<{ name: string; values: number[] }>;
      unit?: string;
    }
  | { type: 'timeline'; items: Array<{ when: string; title: string; detail?: string; place?: string }> }
  | { type: 'questions'; items: Question[] }
  | { type: 'steps'; items: string[]; current?: number }
  | { type: 'map'; places: MapPlace[]; route?: boolean; legs?: MapLeg[] }
  | { type: 'diagram'; nodes: Array<{ id: string; label: string }>; links: Array<{ from: string; to: string; label?: string }> }
  | { type: 'drawing'; svg: string; caption?: string }
  | { type: 'picture'; dataUrl: string; caption?: string }
  | {
      type: 'scores';
      criteria: Array<{ name: string; weight: number }>;
      options: Array<{ name: string; scores: number[] }>;
    }
  | { type: 'calculator'; calc: CalcName; values: Record<string, number> }
  | { type: 'breathing'; pattern: number[]; minutes: number }
);

export interface Canvas {
  id: string;
  title: string;
  blocks: CanvasBlock[];
}

/** Weighted average per option, best first. */
export function rankOptions(block: {
  criteria: Array<{ name: string; weight: number }>;
  options: Array<{ name: string; scores: number[] }>;
}): Array<{ name: string; score: number }> {
  const total = block.criteria.reduce((n, c) => n + c.weight, 0) || 1;
  return block.options
    .map((o) => ({
      name: o.name,
      score: block.criteria.reduce((n, c, i) => n + c.weight * (o.scores[i] ?? 0), 0) / total,
    }))
    .sort((a, b) => b.score - a.score);
}
