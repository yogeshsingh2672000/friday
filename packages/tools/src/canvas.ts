import { nanoid } from 'nanoid';
import { defineTool, z, type AnyToolDefinition } from '@friday/llm';
import { CALCS, calcValues, rankOptions, type CalcName, type Canvas, type CanvasBlock, type EventBus, type Scope } from '@friday/shared';
import type { PermissionGate } from './permission-gate.js';
import { safeGet } from './safe-get.js';
import type { UIEventMap } from './ui-tools.js';

const short = z.string().max(300);
const base = { id: z.string().max(40).optional().describe('Short name, needed to change it later'), title: z.string().max(100).optional() };
const CALC_NAMES = Object.keys(CALCS) as [CalcName, ...CalcName[]];

export const blockSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('text'), text: z.string().max(4000) }),
  z.object({
    ...base, type: z.literal('table'), columns: z.array(short).min(1).max(10),
    rows: z.array(z.array(short)).max(60).describe('To compare things, give each thing its own row'), best: short.optional().describe('First cell of the recommended row'),
  }),
  z.object({
    ...base, type: z.literal('chart'), kind: z.enum(['line', 'bar', 'pie']), labels: z.array(short).min(1).max(400),
    series: z.array(z.object({ name: short, values: z.array(z.number()).max(400) })).min(1).max(6), unit: z.string().max(12).optional(),
  }),
  z.object({
    ...base, type: z.literal('timeline'),
    items: z.array(z.object({ when: short, title: short, detail: short.optional() })).min(1).max(40),
  }),
  z.object({
    ...base, type: z.literal('steps'), items: z.array(z.string().max(500)).min(1).max(40),
    current: z.number().int().min(1).optional().describe('Step being done now, from 1'),
  }),
  z.object({
    ...base, type: z.literal('map'), route: z.boolean().optional().describe('Join the places in order'),
    places: z.array(z.object({ name: z.string().max(120).describe('With city, e.g. "Baga Beach, Goa"'), note: short.optional() })).min(1).max(20),
  }),
  z.object({
    ...base, type: z.literal('diagram'), nodes: z.array(z.object({ id: z.string().max(40), label: z.string().max(80) })).min(1).max(30),
    links: z.array(z.object({ from: z.string(), to: z.string(), label: z.string().max(40).optional() })).max(60),
  }),
  z.object({
    ...base, type: z.literal('drawing'), caption: short.optional(),
    svg: z.string().max(60_000).describe('Complete <svg> with viewBox; dark background behind it, so use light colours or draw your own background'),
  }),
  z.object({
    ...base, type: z.literal('scores'),
    criteria: z.array(z.object({ name: short, weight: z.number().min(0).max(10) })).min(1).max(10),
    options: z.array(z.object({ name: short, scores: z.array(z.number().min(0).max(10)) })).min(2).max(8),
  }),
  z.object({ ...base, type: z.literal('calculator'), calc: z.enum(CALC_NAMES), values: z.record(z.number()) }),
  z.object({
    ...base, type: z.literal('breathing'), pattern: z.array(z.number().min(0).max(20)).min(2).max(4).describe('Seconds: in, hold, out, hold'),
    minutes: z.number().min(0.5).max(30),
  }),
]);
export type BlockInput = z.infer<typeof blockSchema>;

const HISTORY = 8;
const MAX_CONTEXT = 3500;

/** The canvas on screen and the last few before it. */
export class CanvasStore {
  current: Canvas | null = null;
  private past: Canvas[] = [];
  /** Personal data a canvas was made from; it goes when that permission ends. */
  private scopes = new Map<string, Set<Scope>>();

  constructor(
    private readonly bus: EventBus<UIEventMap>,
    private readonly gate: Pick<PermissionGate, 'has' | 'readIn' | 'markRead'> & { bus: PermissionGate['bus'] },
  ) {
    gate.bus.on('changed', () => {
      for (const c of [...this.past]) {
        if ([...(this.scopes.get(c.id) ?? [])].every((s) => gate.has(s))) continue;
        this.past = this.past.filter((x) => x !== c);
        void bus.emit('ui.clear', { id: c.id });
        if (this.current === c) this.close();
      }
    });
  }

  async show(title: string, blocks: BlockInput[], turnId: string, signal?: AbortSignal): Promise<{ canvas: Canvas; notes: string[] }> {
    const { ready, notes } = await finishBlocks(blocks, [], signal);
    return { canvas: this.put({ id: nanoid(8), title, blocks: ready }, turnId), notes };
  }

  put(canvas: Canvas, turnId: string): Canvas {
    const scopes = this.scopes.get(canvas.id) ?? new Set<Scope>();
    for (const s of this.gate.readIn(turnId)) scopes.add(s);
    this.scopes.set(canvas.id, scopes);
    this.current = canvas;
    this.past = [canvas, ...this.past.filter((c) => c.id !== canvas.id)].slice(0, HISTORY);
    void this.bus.emit('ui.canvas', { canvas });
    return canvas;
  }

  open(id: string): void {
    const found = this.past.find((c) => c.id === id);
    if (!found) return;
    this.current = found;
    void this.bus.emit('ui.canvas', { canvas: found });
  }

  close(): void {
    this.current = null;
    void this.bus.emit('ui.canvas', { canvas: null });
  }

  /** What the model needs to know to change what is on screen. */
  context(turnId: string): string {
    if (!this.current) return '';
    for (const s of this.scopes.get(this.current.id) ?? []) this.gate.markRead(turnId, s);
    const blocks = this.current.blocks.map((b) =>
      b.type === 'drawing' ? { ...b, svg: '(drawing)' } : b.type === 'picture' ? { ...b, dataUrl: '(picture)' } : b,
    );
    const text = JSON.stringify({ title: this.current.title, blocks });
    return `Canvas on screen now (change it with canvas_edit): ${text.length > MAX_CONTEXT ? `${text.slice(0, MAX_CONTEXT)}… (cut)` : text}`;
  }
}

async function finishBlocks(blocks: BlockInput[], taken: string[], signal?: AbortSignal): Promise<{ ready: CanvasBlock[]; notes: string[] }> {
  const used = new Set(taken);
  const notes: string[] = [];
  const ready: CanvasBlock[] = [];
  for (const input of blocks) {
    let n = ready.length + 1;
    let id = input.id && !used.has(input.id) ? input.id : `b${n}`;
    while (used.has(id)) id = `b${++n}`;
    used.add(id);
    const { block, note } = await finishBlock(input, id, signal);
    if (note) notes.push(note);
    if (block) ready.push(block);
  }
  return { ready, notes };
}

async function finishBlock(input: BlockInput, id: string, signal?: AbortSignal): Promise<{ block: CanvasBlock | null; note?: string }> {
  switch (input.type) {
    case 'map': {
      const found = await Promise.all(input.places.map((p) => findPlace(p.name, signal).catch(() => null)));
      const places = input.places.flatMap((p, i) => (found[i] ? [{ ...p, ...found[i]! }] : []));
      const lost = input.places.filter((_, i) => !found[i]).map((p) => p.name);
      const note = lost.length ? `Not found on the map: ${lost.join('; ')}` : undefined;
      return { block: places.length ? { ...input, id, places } : null, note };
    }
    case 'table':
      return { block: { ...input, id, rows: input.rows.map((r) => input.columns.map((_, i) => r[i] ?? '')) } };
    case 'scores':
      return { block: { ...input, id }, note: `Ranking: ${rankOptions(input).map((o) => `${o.name} ${o.score.toFixed(1)}/10`).join(', ')}` };
    case 'calculator': {
      const values = calcValues(input.calc, input.values);
      return { block: { ...input, id, values }, note: describeCalc(input.calc, values) };
    }
    case 'drawing':
      if (!/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(input.svg)) throw new Error('svg must be a complete <svg> element.');
      return { block: { ...input, id } };
    default:
      return { block: { ...input, id } as CanvasBlock };
  }
}

export function describeCalc(calc: CalcName, values: Record<string, number>): string {
  const results = CALCS[calc].run(values).map((r) => `${r.label}: ${r.unit === '₹' ? '₹' : ''}${Math.round(r.value * 100) / 100}${r.unit === '%' ? '%' : ''}`);
  return `${CALCS[calc].title} (${JSON.stringify(values)}): ${results.join('; ')}. ${CALCS[calc].note ?? ''}`.trim();
}

const placeCache = new Map<string, { lat: number; lon: number }>();

async function findPlace(name: string, signal?: AbortSignal): Promise<{ lat: number; lon: number } | null> {
  const key = name.toLowerCase();
  const known = placeCache.get(key);
  if (known) return known;
  const res = await safeGet(`https://photon.komoot.io/api/?limit=1&q=${encodeURIComponent(name)}`, { signal, timeoutMs: 8000 });
  const at = JSON.parse(res.body.toString('utf8')).features?.[0]?.geometry?.coordinates;
  if (!Array.isArray(at)) return null;
  const place = { lon: Number(at[0]), lat: Number(at[1]) };
  if (placeCache.size > 500) placeCache.clear();
  placeCache.set(key, place);
  return place;
}

const mapNames = (blocks: BlockInput[] = []) => blocks.flatMap((b) => (b.type === 'map' ? b.places.map((p) => p.name) : [])).join('; ');

export function buildCanvasTools(store: CanvasStore): AnyToolDefinition[] {
  return [
    defineTool({
      name: 'canvas_show',
      description:
        'Draw a new canvas, the large area in the middle of the screen: tables, charts, maps, timelines, step lists, diagrams, drawings (SVG), weighted scores, money calculators with sliders, a breathing guide. Use it for comparisons, plans, explanations and anything easier to see than to hear. Say the gist aloud, do not read it out.',
      tags: ['ui', 'canvas'],
      effect: 'friday',
      input: z.object({ title: z.string().max(100), blocks: z.array(blockSchema).min(1).max(12) }),
      outbound: ({ blocks }) => (mapNames(blocks) ? { kind: 'query', text: mapNames(blocks) } : null),
      run: async ({ title, blocks }, ctx) => {
        const { canvas, notes } = await store.show(title, blocks, ctx.turnId, ctx.signal);
        return { shown: true, blocks: canvas.blocks.map((b) => b.id), notes };
      },
    }),
    defineTool({
      name: 'canvas_edit',
      description: 'Change the canvas on screen instead of drawing it again. Send only what changes.',
      tags: ['ui', 'canvas'],
      effect: 'friday',
      input: z.object({
        title: z.string().max(100).optional(),
        put: z.array(blockSchema).max(12).optional().describe('Blocks to add, or to replace when the id exists'),
        remove: z.array(z.string()).optional().describe('Ids of blocks to remove'),
        rows: z
          .object({
            block: z.string(),
            remove: z.array(short).optional().describe('First cells of the rows to remove'),
            put: z.array(z.array(short)).optional().describe('Rows to add, or to replace when the first cell exists'),
            best: short.optional(),
          })
          .optional()
          .describe('Change rows of one table'),
        step: z.object({ block: z.string(), current: z.number().int().min(1) }).optional().describe('Move to a step'),
      }),
      outbound: ({ put }) => (mapNames(put) ? { kind: 'query', text: mapNames(put) } : null),
      run: async ({ title, put = [], remove = [], rows, step }, ctx) => {
        const now = store.current;
        if (!now) throw new Error('No canvas is open. Use canvas_show.');
        const find = (id: string) => {
          const block = blocks.find((b) => b.id === id);
          if (!block) throw new Error(`There is no block "${id}". Blocks: ${blocks.map((b) => `${b.id} (${b.type})`).join(', ')}`);
          return block;
        };
        let blocks: CanvasBlock[] = structuredClone(now.blocks);
        for (const id of remove) blocks = blocks.filter((b) => b !== find(id));
        if (rows) {
          const table = find(rows.block);
          if (table.type !== 'table') throw new Error(`${rows.block} is not a table.`);
          const same = (a = '', b = '') => a.trim().toLowerCase() === b.trim().toLowerCase();
          for (const name of rows.remove ?? []) {
            if (!table.rows.some((r) => same(r[0], name))) throw new Error(`No row "${name}". Rows: ${table.rows.map((r) => r[0]).join(', ')}`);
            table.rows = table.rows.filter((r) => !same(r[0], name));
          }
          for (const row of rows.put ?? []) {
            const at = table.rows.findIndex((r) => same(r[0], row[0]));
            const full = table.columns.map((_, i) => row[i] ?? '');
            if (at >= 0) table.rows[at] = full;
            else table.rows.push(full);
          }
          if (rows.best) table.best = rows.best;
        }
        if (step) {
          const steps = find(step.block);
          if (steps.type !== 'steps') throw new Error(`${step.block} is not a list of steps.`);
          steps.current = Math.min(step.current, steps.items.length);
        }
        const replaced = put.filter((b) => b.id && blocks.some((x) => x.id === b.id));
        const taken = blocks.map((b) => b.id).filter((id) => !replaced.some((b) => b.id === id));
        const { ready, notes } = await finishBlocks(put, taken, ctx.signal);
        for (const block of ready) {
          const at = blocks.findIndex((b) => b.id === block.id);
          if (at >= 0) blocks[at] = block;
          else blocks.push(block);
        }
        if (store.current !== now) throw new Error('Another canvas was opened meanwhile.');
        store.put({ ...now, title: title ?? now.title, blocks }, ctx.turnId);
        return { changed: true, blocks: blocks.map((b) => b.id), notes };
      },
    }),
    defineTool({
      name: 'canvas_close',
      description: 'Close the canvas when the user is done with it.',
      tags: ['ui', 'canvas'],
      effect: 'friday',
      input: z.object({}),
      run: async () => {
        store.close();
        return { closed: true };
      },
    }),
    defineTool({
      name: 'money_calculate',
      description: `Exact money calculations, shown with sliders: ${CALC_NAMES.map((n) => `${n} (${CALCS[n].inputs.map((i) => i.key).join(', ')})`).join('; ')}. Amounts in rupees, rates in percent, years as numbers, yes as 1. For currency get the rate first.`,
      tags: ['compute', 'ui'],
      effect: 'friday',
      input: z.object({ calc: z.enum(CALC_NAMES), values: z.record(z.number()).describe('Only what the user said; the rest gets a sensible start value') }),
      run: async ({ calc, values }, ctx) => {
        const all = calcValues(calc, values);
        await store.show(CALCS[calc].title, [{ type: 'calculator', id: 'calc', calc, values: all }], ctx.turnId, ctx.signal);
        const assumed = CALCS[calc].inputs.filter((i) => values[i.key] === undefined).map((i) => `${i.label}: ${all[i.key]}`);
        return { result: describeCalc(calc, all), assumed };
      },
    }),
  ];
}
