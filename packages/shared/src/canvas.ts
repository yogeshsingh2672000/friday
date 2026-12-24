import type { CalcName } from './money.js';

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
  | { type: 'timeline'; items: Array<{ when: string; title: string; detail?: string }> }
  | { type: 'steps'; items: string[]; current?: number }
  | { type: 'map'; places: Array<{ name: string; note?: string; lat: number; lon: number }>; route?: boolean }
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
