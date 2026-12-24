import ical, { type VEvent } from 'node-ical';
import { safeGet } from '../safe-get.js';

const CACHE_MS = 5 * 60_000;

export interface CalendarEvent {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  notes?: string;
}

/** Reads calendars from their private iCal links, which only allow reading. */
export class CalendarReader {
  private cache: { at: number; calendars: string[] } | null = null;

  constructor(
    private readonly links: string[],
    private readonly check: () => void,
  ) {}

  async events(from: Date, to: Date): Promise<CalendarEvent[]> {
    this.check();
    const out: Array<CalendarEvent & { at: number }> = [];
    for (const text of await this.download()) {
      this.check();
      for (const item of Object.values(ical.sync.parseICS(text))) {
        if (item?.type !== 'VEVENT') continue;
        const event = item as VEvent;
        if (event.status === 'CANCELLED') continue;
        for (const one of ical.expandRecurringEvent(event, { from, to })) {
          const start = new Date(one.start);
          const end = new Date(one.end ?? one.start);
          if (end < from || start > to) continue;
          const source = one.event ?? event;
          out.push({
            at: start.getTime(),
            title: plain(one.summary ?? source.summary) || 'Busy',
            ...(one.isFullDay
              ? { start: day(start), end: day(new Date(Math.max(+start, +end - 1))), allDay: true }
              : { start: local(start), end: local(end), allDay: false }),
            location: plain(source.location) || undefined,
            notes: plain(source.description).slice(0, 400) || undefined,
          });
        }
      }
    }
    return out.sort((a, b) => a.at - b.at).slice(0, 60).map(({ at: _, ...e }) => e);
  }

  forgetCache(): void {
    this.cache = null;
  }

  private async download(): Promise<string[]> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.calendars;
    const calendars = await Promise.all(
      this.links.map(async (link, i) => {
        // The link is a secret, so errors name the calendar by its position only.
        const failed = (why: string) => new Error(`Calendar ${i + 1} could not be read (${why}).`);
        const res = await safeGet(link.replace(/^webcal:/i, 'https:'), { maxBytes: 20_000_000 }).catch(() => {
          throw failed('no connection');
        });
        const text = res.body.toString('utf8');
        if (res.status !== 200) throw failed(`status ${res.status}`);
        if (!text.includes('BEGIN:VCALENDAR')) throw failed('the link is not an iCal address');
        return text;
      }),
    );
    this.cache = { at: Date.now(), calendars };
    return calendars;
  }
}

function plain(value: unknown): string {
  const text = value && typeof value === 'object' && 'val' in value ? (value as { val: unknown }).val : value;
  return typeof text === 'string' ? text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
}

const day = (d: Date) =>
  d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

const local = (d: Date) =>
  d.toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
