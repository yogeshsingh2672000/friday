import type { CancellationToken } from '@friday/shared';
import type { STTEvent, STTListener, STTSession } from './session.js';

const OPEN_LIMIT_MS = 5000;
/** 30 s of 20 ms frames, replayed to the backup so nothing has to be said twice. */
const MAX_KEPT = 1500;

/** Listens with one service, and moves to another in the middle of the turn if the first breaks. */
export class FallbackSTTSession implements STTSession {
  private listeners = new Set<STTListener>();
  private current: STTSession;
  private kept: Int16Array[] = [];
  private heardFinal = false;
  private switched: Promise<void> | null = null;
  private finishing = false;
  private closed = false;
  private token: CancellationToken | undefined;

  constructor(
    primary: STTSession,
    private readonly backup: () => STTSession,
    private readonly onSwitch: (reason: string) => void,
  ) {
    this.current = primary;
    this.follow(primary);
  }

  on(cb: STTListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async open(token?: CancellationToken): Promise<void> {
    this.token = token;
    const first = this.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('it took too long to answer')), OPEN_LIMIT_MS);
      });
      await Promise.race([first.open(token), late]);
    } catch (err) {
      if (this.closed || token?.isCancelled) return;
      await this.change(first, err as Error);
    } finally {
      clearTimeout(timer);
    }
  }

  send(frame: Int16Array): void {
    if (this.closed) return;
    if (!this.heardFinal && !this.switched && this.kept.length < MAX_KEPT) this.kept.push(frame);
    this.current.send(frame);
  }

  async finish(): Promise<void> {
    this.finishing = true;
    await this.current.finish();
    if (this.switched) {
      await this.switched.catch(() => {});
      await this.current.finish();
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.kept = [];
    await this.current.close();
  }

  private follow(session: STTSession): void {
    session.on((ev) => {
      if (this.closed || session !== this.current) return;
      if (ev.type === 'transcript' && ev.segment.isFinal && ev.segment.text) {
        this.heardFinal = true;
        this.kept = [];
      }
      if (ev.type === 'error' && !this.switched && !this.heardFinal) {
        this.change(session, ev.error).catch(() => {});
        return;
      }
      this.emit(ev);
    });
  }

  private change(from: STTSession, reason: Error): Promise<void> {
    this.switched ??= (async () => {
      this.onSwitch(reason.message);
      const next = this.backup();
      const kept = this.kept;
      this.kept = [];
      this.current = next;
      this.follow(next);
      void from.close().catch(() => {});
      // Sessions queue what arrives while they connect, but not before.
      const opening = next.open(this.token);
      for (const frame of kept) next.send(frame);
      await opening;
      if (this.finishing) await next.finish();
    })();
    return this.switched;
  }

  private emit(ev: STTEvent): void {
    for (const cb of [...this.listeners]) cb(ev);
  }
}
