import { nanoid } from 'nanoid';
import { EventBus, getLogger, type Alert, type UpcomingItem } from '@friday/shared';
import { defineTool, z, type AnyToolDefinition } from '@friday/llm';
import { JsonStore } from './json-store.js';
import { readPage } from './safe-get.js';

const log = getLogger('tools:planner');
const TICK_MS = 1000;
const MAX_WATCHES = 20;

type Repeat = 'none' | 'daily' | 'weekdays' | 'weekly';
type Condition = 'changes' | 'contains' | 'no_longer_contains' | 'price_below' | 'price_above';

interface Reminder {
  id: string;
  text: string;
  at: number;
  repeat: Repeat;
  timer?: boolean;
}

interface Watch {
  id: string;
  title: string;
  url: string;
  when: Condition;
  text?: string;
  price?: number;
  everyMinutes: number;
  nextAt: number;
  /** Text seen last time, shortened to a fingerprint-sized piece for `changes`. */
  last?: string;
  problem?: string;
}

interface Saved {
  reminders: Reminder[];
  watches: Watch[];
  /** Local time, HH:MM. */
  briefing: { time: string; nextAt: number } | null;
}

export interface PlannerEvents {
  alert: Alert;
  changed: Record<string, never>;
}

/**
 * Reminders, watched web pages and the daily briefing time. All it can do is
 * tell the user something.
 */
export class Planner {
  readonly bus = new EventBus<PlannerEvents>();
  /** Nothing fires while no page is open to show it; it waits instead. */
  canDeliver: () => boolean = () => false;
  private readonly store: JsonStore<Saved>;
  private timer: ReturnType<typeof setInterval> | null = null;
  private checking = new Set<string>();

  constructor(
    file: string,
    private readonly now: () => number = Date.now,
  ) {
    this.store = new JsonStore<Saved>(file, { reminders: [], watches: [], briefing: null });
  }

  start(): void {
    this.timer ??= setInterval(() => this.tick(), TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get upcoming(): UpcomingItem[] {
    const { reminders, watches, briefing } = this.store.value;
    const items: UpcomingItem[] = [
      ...reminders.map((r) => ({
        id: r.id, kind: 'reminder' as const, title: r.text, at: r.at, ...(r.timer && { timer: true }),
        ...(r.repeat !== 'none' && { detail: `Repeats ${r.repeat === 'weekdays' ? 'on weekdays' : r.repeat}` }),
      })),
      ...watches.map((w) => ({
        id: w.id, kind: 'watch' as const, title: w.title, at: w.nextAt,
        detail: w.problem ?? describe(w),
      })),
    ];
    if (briefing) {
      items.push({ id: 'briefing', kind: 'briefing', title: 'Morning briefing', at: briefing.nextAt, detail: 'Every day' });
    }
    return items.sort((a, b) => a.at - b.at);
  }

  remind(text: string, at: number, repeat: Repeat = 'none', timer = false): Reminder {
    if (!Number.isFinite(at)) throw new Error('That time is not valid. Use e.g. 2026-01-31T17:00.');
    if (at <= this.now()) throw new Error('That time has already passed.');
    const reminder = { id: nanoid(8), text, at, repeat, ...(timer && { timer }) };
    this.change((s) => s.reminders.push(reminder));
    return reminder;
  }

  async watch(input: Pick<Watch, 'title' | 'url' | 'when' | 'text' | 'price' | 'everyMinutes'>): Promise<string> {
    if (this.store.value.watches.length >= MAX_WATCHES) throw new Error(`Only ${MAX_WATCHES} pages can be watched.`);
    const needs = input.when.startsWith('price') ? input.price : input.when === 'changes' ? true : input.text;
    if (needs === undefined || needs === '') throw new Error('Say which text or price to look for.');
    const watch: Watch = { ...input, id: nanoid(8), nextAt: this.now() + input.everyMinutes * 60_000 };
    // Look once now, so a page that cannot be watched is reported straight away.
    const { met, seen } = await look(watch);
    if (input.when.startsWith('price') && seen === undefined) {
      throw new Error('No price was found on that page. It may only appear after scripts run.');
    }
    if (met) return `That is already the case${seen ? ` (${seen})` : ''}, so nothing was set up.`;
    if (watch.when === 'changes') watch.last = seen;
    this.change((s) => s.watches.push(watch));
    return `Watching every ${input.everyMinutes} minutes${watch.when !== 'changes' && seen ? `; now ${seen}` : ''}.`;
  }

  setBriefing(time: string | null): void {
    if (time !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Give the time as HH:MM.');
    this.change((s) => {
      s.briefing = time ? { time, nextAt: nextAt(time, this.now()) } : null;
    });
  }

  cancel(id: string): boolean {
    const before = this.upcoming.length;
    this.change((s) => {
      s.reminders = s.reminders.filter((r) => r.id !== id);
      s.watches = s.watches.filter((w) => w.id !== id);
      if (id === 'briefing') s.briefing = null;
    });
    return this.upcoming.length < before;
  }

  /** Fire whatever is due. Uses the clock, so a laptop that slept catches up. */
  tick(): void {
    if (!this.canDeliver()) return;
    const now = this.now();
    const { reminders, watches, briefing } = this.store.value;

    for (const r of reminders.filter((x) => x.at <= now)) {
      const late = now - r.at > 5 * 60_000;
      this.change((s) => {
        if (r.repeat === 'none') s.reminders = s.reminders.filter((x) => x.id !== r.id);
        else r.at = following(r.at, r.repeat, now);
      });
      const due = new Date(r.repeat === 'none' ? r.at : now).toLocaleString('en-IN', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
      void this.bus.emit('alert', {
        id: nanoid(8), kind: 'reminder', title: r.timer ? 'Time is up' : 'Reminder', body: late ? `${r.text} (was due ${due})` : r.text,
      });
    }

    if (briefing && briefing.nextAt <= now) {
      const late = now - briefing.nextAt > 4 * 3_600_000;
      this.change(() => (briefing.nextAt = nextAt(briefing.time, now)));
      if (!late) {
        void this.bus.emit('alert', {
          id: nanoid(8), kind: 'briefing', title: 'Your morning briefing is ready',
          body: 'Weather, calendar, news and what is due today.', ask: 'Give me my morning briefing',
        });
      }
    }

    for (const w of watches) {
      if (w.nextAt <= now && !this.checking.has(w.id)) void this.check(w);
    }
  }

  private async check(w: Watch): Promise<void> {
    this.checking.add(w.id);
    try {
      const { met, seen } = await look(w);
      const still = this.store.value.watches.includes(w);
      if (!still) return;
      this.change((s) => {
        w.nextAt = this.now() + w.everyMinutes * 60_000;
        delete w.problem;
        if (w.when === 'changes') w.last = seen;
        // A condition is reported once; a page that changes keeps being watched.
        else if (met) s.watches = s.watches.filter((x) => x.id !== w.id);
      });
      if (met) {
        void this.bus.emit('alert', {
          id: nanoid(8), kind: 'watch', title: w.title,
          body: w.when === 'changes' ? 'The page has changed.' : `${describe(w)}${w.when.startsWith('price') ? `: now ${seen}` : ''}.`,
          ask: `Read ${w.url} and tell me what is new`,
        });
      }
    } catch (err) {
      log.debug({ err, url: w.url }, 'watch failed');
      this.change(() => {
        w.nextAt = this.now() + w.everyMinutes * 60_000;
        w.problem = `Last check failed: ${(err as Error).message}`;
      });
    } finally {
      this.checking.delete(w.id);
    }
  }

  private change(fn: (saved: Saved) => void): void {
    fn(this.store.value);
    this.store.save();
    void this.bus.emit('changed', {});
  }
}

/** The next time today or tomorrow that the local clock shows `time`. */
function nextAt(time: string, now: number): number {
  const [h, m] = time.split(':').map(Number);
  const at = new Date(now);
  at.setHours(h!, m!, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

function following(at: number, repeat: Repeat, now: number): number {
  const next = new Date(at);
  do next.setDate(next.getDate() + (repeat === 'weekly' ? 7 : 1));
  while (next.getTime() <= now || (repeat === 'weekdays' && [0, 6].includes(next.getDay())));
  return next.getTime();
}

function describe(w: Watch): string {
  switch (w.when) {
    case 'changes': return 'When the page changes';
    case 'contains': return `When it says “${w.text}”`;
    case 'no_longer_contains': return `When it stops saying “${w.text}”`;
    case 'price_below': return `When the price is below ${w.price}`;
    case 'price_above': return `When the price is above ${w.price}`;
  }
}

export function findPrice(html: string, text: string): number | undefined {
  const number = (s?: string) => {
    const n = Number(s?.replace(/,/g, ''));
    return n > 0 ? n : undefined;
  };
  return (
    number(/"price"\s*:\s*"?([\d,]+(?:\.\d+)?)/.exec(html)?.[1]) ??
    number(/(?:itemprop|property)=["'](?:product:|og:)?price(?::amount)?["'][^>]*content=["']([\d,.]+)/i.exec(html)?.[1]) ??
    number(/(?:₹|Rs\.?|INR|\$|€|£)\s*([\d,]+(?:\.\d+)?)/i.exec(text)?.[1])
  );
}

async function look(w: Watch): Promise<{ met: boolean; seen?: string }> {
  const page = await readPage(w.url, { maxBytes: 3_000_000, maxChars: 400_000 });
  if (page.status >= 400) throw new Error(`the website answered with error ${page.status}`);
  if (w.when.startsWith('price')) {
    const price = findPrice(page.html, page.text);
    if (price === undefined) return { met: false };
    return { met: w.when === 'price_below' ? price < w.price! : price > w.price!, seen: String(price) };
  }
  if (w.when === 'changes') {
    // Digits such as clocks and view counts change on every visit.
    const seen = page.text.replace(/\d+/g, '#').slice(0, 20_000);
    return { met: w.last !== undefined && w.last !== seen, seen };
  }
  const has = page.text.toLowerCase().includes(w.text!.toLowerCase());
  return { met: w.when === 'contains' ? has : !has };
}

export function buildPlannerTools(planner: Planner): AnyToolDefinition[] {
  return [
    defineTool({
      name: 'reminder_set',
      description: 'Remind the user at a time, or after some minutes. It only alerts them. Give either `at` or `inMinutes`. For cooking, focus and other countdowns set `timer`, which shows it counting down on screen; several can run at once.',
      tags: ['planner'],
      effect: 'friday',
      input: z.object({
        text: z.string().min(1).max(300).describe('What to say at that time'),
        at: z.string().optional().describe('Local date and time without a time zone, e.g. 2026-01-31T17:00'),
        inMinutes: z.number().positive().max(60 * 24 * 365).optional(),
        repeat: z.enum(['none', 'daily', 'weekdays', 'weekly']).optional(),
        timer: z.boolean().optional(),
      }),
      run: async ({ text, at, inMinutes, repeat, timer }) => {
        if (!at && !inMinutes) throw new Error('Say when.');
        const time = inMinutes ? Date.now() + inMinutes * 60_000 : new Date(at!).getTime();
        const r = planner.remind(text, time, repeat, timer);
        return { id: r.id, text, when: new Date(r.at).toLocaleString('en-IN', { dateStyle: 'full', timeStyle: 'short' }) };
      },
    }),
    defineTool({
      name: 'watch_page',
      description: 'Keep checking a public web page and alert the user when something happens on it, such as a price drop or a result being published.',
      tags: ['planner'],
      effect: 'friday',
      input: z.object({
        title: z.string().max(100).describe('Short name, e.g. "Headphones price"'),
        url: z.string().url(),
        when: z.enum(['changes', 'contains', 'no_longer_contains', 'price_below', 'price_above']),
        text: z.string().max(200).optional().describe('For contains and no_longer_contains'),
        price: z.number().positive().optional().describe('For price_below and price_above'),
        everyMinutes: z.number().int().min(15).max(1440).optional().describe('Default 60'),
      }),
      outbound: ({ url }) => ({ kind: 'url', text: url }),
      run: async (input) => ({ result: await planner.watch({ ...input, everyMinutes: input.everyMinutes ?? 60 }) }),
    }),
    defineTool({
      name: 'briefing_schedule',
      description: 'Offer the morning briefing every day at a time, or stop doing so.',
      tags: ['planner'],
      effect: 'friday',
      input: z.object({ time: z.string().nullable().describe('24-hour HH:MM, or null to stop') }),
      run: async ({ time }) => {
        planner.setBriefing(time);
        return { everyDayAt: time };
      },
    }),
    defineTool({
      name: 'upcoming_list',
      description: "List the user's reminders, timers and watched pages.",
      tags: ['planner'],
      effect: 'read',
      input: z.object({}),
      run: async () =>
        planner.upcoming.map((u) => ({ ...u, at: new Date(u.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) })),
    }),
    defineTool({
      name: 'upcoming_cancel',
      description: 'Remove a reminder, timer or watched page by its id from upcoming_list.',
      tags: ['planner'],
      effect: 'friday',
      input: z.object({ id: z.string() }),
      run: async ({ id }) => {
        if (!planner.cancel(id)) throw new Error('There is nothing with that id. Call upcoming_list first.');
        return { cancelled: true };
      },
    }),
  ];
}

