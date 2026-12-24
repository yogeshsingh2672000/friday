import { randomUUID } from 'node:crypto';
import {
  EventBus,
  PERMISSION_MS,
  SCOPES,
  getLogger,
  type CancellationToken,
  type PermissionAsk,
  type Scope,
} from '@friday/shared';
import type { ToolGuard } from '@friday/llm';
import { JsonStore } from './json-store.js';

const log = getLogger('tools:permissions');

/** An unanswered question counts as a no. */
const ANSWER_MS = 60_000;

export interface GateEvents {
  ask: PermissionAsk;
  closed: { id: string };
  /** A permission was given, taken back or ran out. */
  changed: Record<string, never>;
}

interface Turn {
  /** Personal data this turn has seen. */
  read: Set<Scope>;
  refused: Set<Scope>;
  /** The user's words and public web text: addresses in it were not made up by the model. */
  known: string;
}

interface Pending {
  ask: PermissionAsk;
  answer: Promise<boolean>;
  settle: (allow: boolean) => void;
}

/**
 * Decides whether personal data may be read. The decision is a comparison of
 * two timestamps made here; the model can neither make it nor influence it. A
 * permission only starts with `answer()` or `set()`, which are reached solely
 * from a click in Friday's page.
 */
export class PermissionGate implements ToolGuard {
  readonly bus = new EventBus<GateEvents>();
  /** Whether a page is connected that could show a question. */
  canAsk: () => boolean = () => false;
  private readonly store: JsonStore<Partial<Record<Scope, number>>>;
  private readonly now: () => number;
  private readonly answerMs: number;
  private pending = new Map<string, Pending>();
  private turns = new Map<string, Turn>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: { file: string; now?: () => number; answerMs?: number }) {
    this.store = new JsonStore(opts.file, {});
    this.now = opts.now ?? Date.now;
    this.answerMs = opts.answerMs ?? ANSWER_MS;
    this.scheduleExpiry();
  }

  /** True for exactly 24 hours after the user said yes. */
  has(scope: Scope): boolean {
    const age = this.now() - (this.store.value[scope] as number);
    // A date in the future (clock moved back) or a damaged file is not a yes.
    return age >= 0 && age < PERMISSION_MS;
  }

  expiresAt(scope: Scope): number | null {
    return this.has(scope) ? this.store.value[scope]! + PERMISSION_MS : null;
  }

  /** Called by every reader of personal data immediately before it reads. */
  assert(scope: Scope): void {
    if (!this.has(scope)) throw new Error(`No permission to read: ${SCOPES[scope]}.`);
  }

  /** Give or take back a permission; for clicks in the page only. */
  set(scope: Scope, allow: boolean): void {
    if (!Object.hasOwn(SCOPES, scope)) return;
    const next = { ...this.store.value };
    if (allow) next[scope] = this.now();
    else delete next[scope];
    this.store.save(next);
    log.info({ scope, allow }, 'permission changed');
    this.scheduleExpiry();
    void this.bus.emit('changed', {});
  }

  /** The user clicked a button on a question. Unknown or late ids do nothing. */
  answer(id: string, allow: boolean): void {
    this.pending.get(id)?.settle(allow === true);
  }

  /** The questions that are waiting, for a page that has just connected. */
  get open(): PermissionAsk[] {
    return [...this.pending.values()].map((p) => p.ask);
  }

  // ---- per turn ---------------------------------------------------------

  beginTurn(turnId: string, userText: string, read: Iterable<Scope> = []): void {
    // One turn runs at a time, so older ones are finished.
    this.turns.clear();
    this.turns.set(turnId, { read: new Set(read), refused: new Set(), known: userText });
  }

  markRead(turnId: string, scope: Scope): void {
    this.turns.get(turnId)?.read.add(scope);
  }

  readIn(turnId: string): Scope[] {
    return [...(this.turns.get(turnId)?.read ?? [])];
  }

  /** Allow reading `scopes`, asking the user if there is no valid permission. */
  async ensure(scopes: Scope[], turnId: string, token?: CancellationToken): Promise<void> {
    const missing = scopes.filter((s) => !this.has(s));
    const turn = this.turns.get(turnId);
    if (missing.length > 0) {
      const names = missing.map((s) => SCOPES[s].toLowerCase()).join(' and ');
      if (!missing.some((s) => turn?.refused.has(s))) {
        const allowed = await this.ask({ kind: 'scope', scopes: missing }, token);
        if (allowed) for (const s of missing) this.set(s, true);
      }
      if (!missing.every((s) => this.has(s))) {
        for (const s of missing) turn?.refused.add(s);
        throw new Error(
          `The user did not give permission to read ${names}. Do not try again in this reply; say so briefly.`,
        );
      }
    }
    for (const s of scopes) turn?.read.add(s);
  }

  /**
   * Stop personal data from leaving through a web request. An address written
   * by the model could carry it, as could a search made after reading it, so
   * the user sees the exact text first.
   */
  async checkOutbound(
    out: { kind: 'url' | 'query'; text: string },
    turnId: string,
    token?: CancellationToken,
  ): Promise<void> {
    const turn = this.turns.get(turnId);
    if (!turn) return;
    const safe =
      out.kind === 'url'
        ? turn.read.size === 0 || turn.known.includes(out.text)
        : ![...turn.read].some((s) => s !== 'memory');
    if (safe) return;
    const detail = out.kind === 'url' ? `Open ${out.text}` : `Search the web for: ${out.text}`;
    if (!(await this.ask({ kind: 'once', scopes: [...turn.read], detail }, token))) {
      throw new Error('The user did not allow this web request. Continue without it.');
    }
  }

  sawWebText(turnId: string, text: string): void {
    const turn = this.turns.get(turnId);
    if (turn) turn.known += `\n${text}`;
  }

  private async ask(
    question: Pick<PermissionAsk, 'kind' | 'scopes' | 'detail'>,
    token?: CancellationToken,
  ): Promise<boolean> {
    if (token?.isCancelled || !this.canAsk()) return false;
    // Two tools that need the same thing share one question.
    for (const { ask, answer } of this.pending.values()) {
      if (
        ask.kind === question.kind &&
        ask.detail === question.detail &&
        question.scopes.every((s) => ask.scopes.includes(s))
      ) {
        return answer;
      }
    }
    const id = randomUUID();
    const ask: PermissionAsk = { ...question, id, expiresAt: Date.now() + this.answerMs };
    let settle!: (allow: boolean) => void;
    const answer = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => settle(false), this.answerMs);
      settle = (allow) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        void this.bus.emit('closed', { id });
        resolve(allow);
      };
    });
    this.pending.set(id, { ask, answer, settle });
    token?.onCancel(() => settle(false));
    void this.bus.emit('ask', ask);
    return answer;
  }

  /** Lets the page and caches know when a permission runs out; `has` never relies on it. */
  private scheduleExpiry(): void {
    if (this.timer) clearTimeout(this.timer);
    const ends = (Object.keys(SCOPES) as Scope[])
      .map((s) => this.expiresAt(s))
      .filter((t): t is number => t !== null);
    if (ends.length === 0) return;
    this.timer = setTimeout(
      () => {
        this.scheduleExpiry();
        void this.bus.emit('changed', {});
      },
      Math.min(...ends) - this.now() + 50,
    );
    this.timer.unref();
  }
}
