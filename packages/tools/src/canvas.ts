import { nanoid } from 'nanoid';
import { defineTool, z, type AnyToolDefinition } from '@friday/llm';
import { CALCS, calcValues, rankOptions, type CalcName, type Canvas, type CanvasBlock, type EventBus, type MapCommand, type MapPlace, type Question, type Scope } from '@friday/shared';
import type { PermissionGate } from './permission-gate.js';
import { distanceKm, findLegs } from './routes.js';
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
    items: z.array(z.object({ when: short, title: short, detail: short.optional(), place: short.optional().describe('Name of the place on the map of this canvas, so a click goes there') })).min(1).max(40),
  }),
  z.object({
    ...base, type: z.literal('steps'), items: z.array(z.string().max(500)).min(1).max(40),
    current: z.number().int().min(1).optional().describe('Step being done now, from 1'),
  }),
  z.object({
    ...base, type: z.literal('map'), route: z.boolean().optional().describe('Join the places in order'),
    places: z
      .array(
        z.object({
          name: z.string().max(120).describe('With city, e.g. "Baga Beach, Goa"'), note: short.optional(),
          near: z.array(z.number()).max(2).optional().describe('Your best guess of [latitude, longitude], e.g. [15.55, 73.75]. Always give it'),
          day: z.number().int().min(1).max(60).optional().describe('Day of the trip; days get their own colour'),
          by: z.enum(['walk', 'drive', 'bus', 'train', 'boat', 'flight']).optional().describe('How one gets here from the place before'),
        }),
      )
      .min(1)
      .max(20),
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

export const questionSchema = z.object({
  question: z.string().min(3).max(200),
  options: z.array(z.object({ label: z.string().min(1).max(80), detail: z.string().max(160).optional() })).min(2).max(6),
  many: z.boolean().optional().describe('More than one may be chosen'),
});
const QUESTIONS = 'questions';

const HISTORY = 8;
const MAX_CONTEXT = 3500;

/** The canvas on screen and the last few before it. */
export class CanvasStore {
  current: Canvas | null = null;
  /** Told by the page, which runs the tour. */
  tourPausedAt: string | null = null;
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

  /** Put questions on top of what is on screen, or on a canvas of their own. */
  ask(items: Question[], turnId: string): void {
    const now = this.current;
    const rest = now?.blocks.filter((b) => b.type !== 'questions') ?? [];
    const title = items.length > 1 ? 'A few questions' : 'A question';
    this.put({ id: now?.id ?? nanoid(8), title: now?.title ?? title, blocks: [{ id: QUESTIONS, type: 'questions', items }, ...rest] }, turnId);
  }

  get asking(): boolean {
    return this.current?.blocks.some((b) => b.type === 'questions') ?? false;
  }

  /** Whatever the user says next is the answer, or shows that the question no longer matters. */
  settleQuestions(): void {
    const now = this.current;
    if (!now || !this.asking) return;
    const blocks = now.blocks.filter((b) => b.type !== 'questions');
    if (blocks.length > 0) {
      const next = { ...now, blocks };
      this.current = next;
      this.past = this.past.map((c) => (c.id === now.id ? next : c));
      void this.bus.emit('ui.canvas', { canvas: next });
      return;
    }
    this.past = this.past.filter((c) => c.id !== now.id);
    this.close();
    void this.bus.emit('ui.clear', { id: now.id });
  }

  get mapPlaces(): MapPlace[] {
    return this.current?.blocks.flatMap((b) => (b.type === 'map' ? b.places : [])) ?? [];
  }

  open(id: string): void {
    const found = this.past.find((c) => c.id === id);
    if (!found) return;
    this.current = found;
    void this.bus.emit('ui.canvas', { canvas: found });
  }

  sendMap(command: MapCommand): void {
    void this.bus.emit('ui.map', command);
  }

  close(): void {
    this.current = null;
    void this.bus.emit('ui.canvas', { canvas: null });
  }

  /** What the model needs to know to change what is on screen. */
  context(turnId: string): string {
    if (!this.current) return '';
    for (const s of this.scopes.get(this.current.id) ?? []) this.gate.markRead(turnId, s);
    const blocks = this.current.blocks.map((b) => {
      if (b.type === 'drawing') return { ...b, svg: '(drawing)' };
      if (b.type === 'picture') return { ...b, dataUrl: '(picture)' };
      if (b.type !== 'map') return b;
      return { ...b, legs: undefined, places: b.places.map(({ name, note, day, by }) => ({ name, note, day, by })) };
    });
    const text = JSON.stringify({ title: this.current.title, blocks });
    const tour = this.tourPausedAt ? `\nA tour of the map is paused at ${this.tourPausedAt}. For "go on" call map_move with continue_tour; do not start a new tour.` : '';
    return `Canvas on screen now (change it with canvas_edit): ${text.length > MAX_CONTEXT ? `${text.slice(0, MAX_CONTEXT)}… (cut)` : text}${tour}`;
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
      const found = await findPlaces(input.places, signal);
      const places = input.places.flatMap(({ near: _, ...p }, i) => (found[i] ? [{ ...p, ...found[i]! }] : []));
      const lost = input.places.filter((_, i) => !found[i]).map((p) => p.name);
      const notes = lost.length ? [`Not found on the map: ${lost.join('; ')}`] : [];
      if (places.length === 0) return { block: null, note: notes[0] };
      const legs = input.route && places.length > 1 ? await findLegs(places) : undefined;
      if (legs) {
        const way = legs.map((l, i) => `${places[i]!.name} to ${places[i + 1]!.name}: ${l.mode}, ${l.km} km, ${l.minutes} min${l.exact ? '' : ' (rough estimate)'}`);
        notes.push(`Ways: ${way.join('; ')}`);
      }
      return { block: { ...input, id, places, ...(legs && { legs }) }, note: notes.join('. ') || undefined };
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

interface At {
  lat: number;
  lon: number;
}
const placeCache = new Map<string, At>();
/** Set after the search service refused, so that every place does not wait for it again. */
let searchRestsUntil = 0;

async function getJson(url: string, signal?: AbortSignal): Promise<any> {
  const res = await safeGet(url, { signal, timeoutMs: 6000 });
  if (res.status !== 200) throw new Error(`place search: ${res.status}`);
  return JSON.parse(res.body.toString('utf8'));
}

async function searchPlace(name: string, signal?: AbortSignal): Promise<At | null> {
  if (Date.now() < searchRestsUntil) throw new Error('resting');
  try {
    const data = await getJson(`https://photon.komoot.io/api/?limit=1&q=${encodeURIComponent(name)}`, signal);
    const at = data.features?.[0]?.geometry?.coordinates;
    return Array.isArray(at) ? { lon: Number(at[0]), lat: Number(at[1]) } : null;
  } catch (err) {
    if (!signal?.aborted) searchRestsUntil = Date.now() + 5 * 60_000;
    throw err;
  }
}

async function wikiPlace(name: string, signal?: AbortSignal): Promise<At | null> {
  const query = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', generator: 'search', gsrsearch: name, gsrlimit: '3', prop: 'coordinates' });
  const pages: any[] = (await getJson(`https://en.wikipedia.org/w/api.php?${query}`, signal)).query?.pages ?? [];
  const at = pages.sort((a, b) => a.index - b.index).find((p) => p.coordinates?.[0])?.coordinates[0];
  return at ? { lat: at.lat, lon: at.lon } : null;
}

/** `near` is the model's own guess: it rules out a namesake elsewhere, and is used when nothing is found. */
export async function findPlace(name: string, signal?: AbortSignal, near?: At): Promise<At | null> {
  const key = name.toLowerCase();
  const known = placeCache.get(key);
  if (known) return known;
  for (const search of [searchPlace, wikiPlace]) {
    const at = await search(name, signal).catch(() => null);
    if (!at || (near && distanceKm(at, near) > 80)) continue;
    if (placeCache.size > 500) placeCache.clear();
    placeCache.set(key, at);
    return at;
  }
  return near ?? null;
}

/** A few at a time: these are free services for everyone. */
async function findPlaces(places: Array<{ name: string; near?: number[] }>, signal?: AbortSignal): Promise<Array<At | null>> {
  const found: Array<At | null> = places.map(() => null);
  let next = 0;
  const worker = async () => {
    while (next < places.length) {
      const i = next++;
      const { name, near } = places[i]!;
      const guess = near?.length === 2 && Math.abs(near[0]!) <= 90 && Math.abs(near[1]!) <= 180 ? { lat: near[0]!, lon: near[1]! } : undefined;
      found[i] = await findPlace(name, signal, guess).catch(() => null);
    }
  };
  await Promise.all([worker(), worker()]);
  return found;
}

function onMap(store: CanvasStore, name: string): MapPlace | null {
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  const wanted = plain(name);
  const places = store.mapPlaces;
  return (
    places.find((p) => plain(p.name) === wanted) ??
    places.find((p) => plain(p.name).startsWith(wanted) || wanted.startsWith(plain(p.name.split(',')[0]!))) ??
    null
  );
}

const mapNames = (blocks: BlockInput[] = []) => blocks.flatMap((b) => (b.type === 'map' ? b.places.map((p) => p.name) : [])).join('; ');

export function buildCanvasTools(store: CanvasStore): AnyToolDefinition[] {
  return [
    defineTool({
      name: 'canvas_show',
      description:
        'Draw a new canvas, the large area in the middle of the screen: tables, charts, 3D maps with routes, timelines, step lists, diagrams, drawings (SVG), weighted scores, money calculators with sliders, a breathing guide. Use it for comparisons, plans, explanations and anything easier to see than to hear. Say the gist aloud, do not read it out.',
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
      name: 'ask_user',
      description:
        'Show 1 to 4 questions on the canvas with options to click, when the answers would really change what you do. Put everything you need to know in one go. Give real, different options, best guess first; the user can also type or say something else. Afterwards say in a few words what you need, then stop and wait for the answer. Not for permission to read personal data.',
      tags: ['ui', 'canvas'],
      effect: 'friday',
      input: z.object({ questions: z.array(questionSchema).min(1).max(4) }),
      run: async ({ questions }, ctx) => {
        store.ask(questions, ctx.turnId);
        return { shown: true, note: 'The answer comes as the next message. End your turn now.' };
      },
    }),
    defineTool({
      name: 'map_move',
      description: 'Move the map on the canvas: go to a place (also one that is not on it), show everything (overview), change the look, or pause, continue or stop the tour.',
      tags: ['ui', 'canvas'],
      effect: 'friday',
      input: z.object({
        action: z.enum(['go', 'overview', 'look', 'pause_tour', 'continue_tour', 'stop_tour']),
        place: z.string().max(120).optional().describe('For go'),
        look: z.enum(['dark', 'satellite', 'streets']).optional().describe('For look'),
      }),
      outbound: ({ place }) => (place ? { kind: 'query', text: place } : null),
      run: async ({ action, place, look }, ctx) => {
        if (store.mapPlaces.length === 0) throw new Error('There is no map on the canvas. Show one with canvas_show first.');
        if (action === 'go') {
          if (!place) throw new Error('Say which place.');
          const at = onMap(store, place) ?? (await findPlace(place, ctx.signal));
          if (!at) throw new Error(`I could not find ${place}.`);
          store.sendMap({ action, name: 'name' in at ? String(at.name) : place, lat: at.lat, lon: at.lon });
        } else if (action === 'look') {
          if (!look) throw new Error('Say which look: dark, satellite or streets.');
          store.sendMap({ action, look });
        } else store.sendMap({ action });
        return { done: true };
      },
    }),
    defineTool({
      name: 'map_tour',
      description:
        'Give a spoken tour of the map on the canvas, only when the user asks for one: the camera flies from stop to stop and your words are spoken at each. Write 1 to 3 vivid, true sentences per stop. It starts after you finish, so say only a few words yourself.',
      tags: ['ui', 'canvas'],
      effect: 'friday',
      input: z.object({ stops: z.array(z.object({ place: z.string().max(120).describe('A place on the map'), say: z.string().min(5).max(600) })).min(1).max(20) }),
      run: async ({ stops }) => {
        const missing = stops.filter((s) => !onMap(store, s.place)).map((s) => s.place);
        if (missing.length) throw new Error(`Not on the map: ${missing.join('; ')}. Places: ${store.mapPlaces.map((p) => p.name).join('; ') || 'none'}`);
        store.sendMap({ action: 'tour', stops: stops.map(({ place, say }) => ({ ...onMap(store, place)!, say })).map(({ name, lat, lon, say }) => ({ name, lat, lon, say })) });
        return { starting: true, note: 'Do not repeat the tour text.' };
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
