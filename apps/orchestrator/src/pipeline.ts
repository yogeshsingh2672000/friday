import type Anthropic from '@anthropic-ai/sdk';
import { nanoid } from 'nanoid';

type MessageParam = Anthropic.MessageParam;
import {
  CancellationError,
  EventBus,
  getLogger,
  type AgentMessage,
  type CancellationToken,
  type ToolCallSummary,
  type TurnStep,
} from '@friday/shared';
import type { STTSession } from '@friday/stt';
import {
  AGENTS,
  AgentRouter,
  atLeast,
  chooseEffort,
  type Effort,
  buildSystem,
  type AgentId,
  type LLMProvider,
  type StreamEvent,
  type ToolRegistry,
} from '@friday/llm';
import type { TTSSession } from '@friday/tts';
import type { CanvasStore, PermissionGate, SkillBook } from '@friday/tools';
import { withoutName } from './wake-word.js';
import { ConversationSummariser, MemoryStore, type SearchHit } from '@friday/memory';
import type { FridayStateMachine } from './state-machine.js';
import type { InterruptionManager } from './interruption.js';

const log = getLogger('orchestrator:pipeline');

export interface PipelineEvents {
  'stt.partial': { turnId: string; text: string };
  'stt.final': { turnId: string; text: string };
  'stt.endpoint': { turnId: string };
  'agent.route': { turnId: string; agent: AgentId; reason: string };
  'turn.step': { turnId: string; step: TurnStep };
  'memory.status': { available: boolean };
  'assistant.delta': { turnId: string; text: string };
  'assistant.done': { turnId: string; text: string };
  'tool.update': { turnId: string; tool: ToolCallSummary };
  'tts.start': { turnId: string; sampleRate: number };
  'tts.frame': { turnId: string; pcm: Int16Array };
  'tts.end': { turnId: string };
  'tts.failed': { turnId: string; reason: string };
  'pipeline.error': { error: Error; recoverable: boolean };
}

export interface PipelineConfig {
  state: FridayStateMachine;
  interrupts: InterruptionManager;
  bus: EventBus<PipelineEvents>;
  registry: ToolRegistry;
  store: MemoryStore;
  summariser: ConversationSummariser;
  llm: LLMProvider;
  router: AgentRouter;
  gate: PermissionGate;
  createStt: (opts?: { anyLanguage?: boolean }) => STTSession;
  canvas?: Pick<CanvasStore, 'context' | 'asking' | 'settleQuestions'>;
  skills?: Pick<SkillBook, 'context' | 'anyLanguage' | 'effort' | 'skills' | 'status'>;
  /** Null when the client speaks replies itself. */
  createTts: (() => TTSSession) | null;
  maxTokens: number;
}

interface ActiveTurn {
  turnId: string;
  token: CancellationToken;
  stt: STTSession;
  tts: TTSSession | null;
  finalText: string;
  partialText: string;
  llmStarted: boolean;
  endpointFired: boolean;
  /** What was said ended without a space, and a tool ran since. */
  needsSpace: boolean;
  said: string;
}

const MEMORY_RETRY_MS = 60_000;
const MAX_UNSAVED_HISTORY = 40;

/**
 * Realtime pipeline coordinator. One Pipeline instance per session (one
 * connected renderer). Holds long-lived Deepgram + ElevenLabs sessions per
 * turn, drives Claude streaming, applies interruption uniformly across all
 * components.
 */
export class Pipeline {
  private memoryRetryAt = 0;
  memoryAvailable = true;
  private history: AgentMessage[] = [];
  private active: ActiveTurn | null = null;
  /** Of the turn before, for when this one only answers its question. */
  private lastEffort: Effort = 'low';
  private announcement: TTSSession | null = null;

  /** Sound that arrives while an older turn is still being stopped. */
  private early: Int16Array[] | null = null;

  /** Off while the client has Friday's voice muted, so no speech is paid for. */
  voiceEnabled = true;

  constructor(private readonly cfg: PipelineConfig) {}

  get currentTurn(): ActiveTurn | null {
    return this.active;
  }

  /**
   * Begin a new turn — called when the wake word fires on the client. Opens
   * a Deepgram session and arms cancellation. Audio frames must be pushed
   * via `pushAudio()` afterwards. With `audio: false` (typed input) no Deepgram
   * session is opened.
   */
  async beginTurn({ audio = true }: { audio?: boolean } = {}): Promise<string> {
    if (this.active) {
      // Already a turn in flight — interrupt it cleanly first.
      await this.interrupt('manual');
    }

    this.announcement?.interrupt();
    this.announcement = null;

    const turnId = this.cfg.state.startTurn();
    const token = this.cfg.interrupts.arm(turnId);

    // After an interrupt the state should be idle; if it isn't (e.g. an
    // error phase), force it back so the transition to listening is legal.
    if (this.cfg.state.phase !== 'idle') {
      this.cfg.state.reset();
      this.cfg.state.startTurn();
    }
    this.cfg.state.transition('listening', 'turn begin');

    const stt = this.cfg.createStt({ anyLanguage: this.cfg.skills?.anyLanguage });

    this.active = {
      turnId,
      token,
      stt,
      tts: this.voiceEnabled ? (this.cfg.createTts?.() ?? null) : null,
      finalText: '',
      partialText: '',
      llmStarted: false,
      endpointFired: false,
      needsSpace: false,
      said: '',
    };

    if (this.active.tts) this.wireTts(this.active, this.active.tts);

    const early = this.early ?? [];
    this.early = null;

    if (!audio) {
      this.cfg.state.transition('transcribing', 'typed input');
      return turnId;
    }

    stt.on(async (ev) => {
      if (!this.active || this.active.turnId !== turnId) return;
      switch (ev.type) {
        case 'transcript': {
          if (ev.segment.isFinal) {
            this.active.finalText = (this.active.finalText + ' ' + ev.segment.text).trim();
            this.active.partialText = '';
            this.cfg.state.appendFinalTranscript(ev.segment.text);
            await this.cfg.bus.emit('stt.final', { turnId, text: ev.segment.text });
          } else {
            this.active.partialText = ev.segment.text;
            this.cfg.state.appendPartialTranscript(ev.segment.text);
            await this.cfg.bus.emit('stt.partial', { turnId, text: ev.segment.text });
          }
          break;
        }
        case 'utterance_end': {
          this.handleEndpoint(turnId).catch((err) => log.error({ err }, 'endpoint handler failed'));
          break;
        }
        case 'error': {
          if (this.active.llmStarted) break;
          this.cfg.state.setError(ev.error.message);
          await this.cfg.bus.emit('pipeline.error', { error: ev.error, recoverable: true });
          await this.endTurn('stt-error');
          break;
        }
      }
    });

    try {
      const opening = stt.open(token);
      for (const frame of early) stt.send(frame);
      await opening;
      // If the turn was cancelled / ended while we were awaiting STT (a fast
      // double-tap of the Wake button is the common case), bail out — the
      // state machine has already moved back to `idle` and a forced
      // `transcribing` transition would throw.
      if (!this.active || this.active.turnId !== turnId || token.isCancelled) {
        try {
          await stt.close();
        } catch {}
        return turnId;
      }
      if (this.cfg.state.phase === 'listening') {
        this.cfg.state.transition('transcribing', 'stt open');
      }
    } catch (err) {
      if (token.isCancelled || this.active?.turnId !== turnId) {
        // Cancellation, or a failure the `error` event above already reported.
        // Either way the orchestrator has moved on. Just clean up STT.
        try {
          await stt.close();
        } catch {}
        return turnId;
      }
      this.cfg.state.setError((err as Error).message);
      try {
        this.cfg.state.transition('error', 'stt open failed');
      } catch {}
      throw err;
    }

    return turnId;
  }

  /** Keep sound from now on until `beginTurn` has a session for it. */
  expectTurn(): void {
    this.early = [];
  }

  pushAudio(frame: Int16Array): void {
    if (this.early) {
      this.early.push(frame);
      return;
    }
    if (!this.active) return;
    this.active.stt.send(frame);
  }

  /**
   * Called when the client signals end-of-audio (mic stopped) or Deepgram
   * fires utterance_end. Triggers STT finalisation and starts the LLM stream.
   */
  async finishAudio(): Promise<void> {
    const turn = this.active;
    if (!turn || turn.endpointFired) return;
    // The last words are often still being transcribed at this point.
    await turn.stt.finish();
    await this.handleEndpoint(turn.turnId);
  }

  /**
   * Inject text into the active turn as if it had arrived via STT. Used for
   * the `client.text` path (typed input) where there is no audio. Must be
   * called between `beginTurn()` and `finishAudio()`.
   */
  injectText(text: string): void {
    if (!this.active) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    this.active.finalText = (this.active.finalText + ' ' + trimmed).trim();
    this.cfg.state.appendFinalTranscript(trimmed);
    void this.cfg.bus.emit('stt.final', { turnId: this.active.turnId, text: trimmed });
  }

  /** Forget the conversation so far. Long-term memories are not affected. */
  clearHistory(): void {
    this.history = [];
  }

  private async handleEndpoint(turnId: string): Promise<void> {
    if (!this.active || this.active.turnId !== turnId) return;
    if (this.active.endpointFired) return;
    this.active.endpointFired = true;
    await this.cfg.bus.emit('stt.endpoint', { turnId });
    if (this.active.llmStarted) return;
    if (this.active.finalText.length === 0 && this.active.partialText.length === 0) {
      // User said nothing usable — back to idle.
      log.warn({ turnId }, 'endpoint with no text — ending turn (no-speech)');
      await this.endTurn('no-speech');
      return;
    }
    this.runLLM(turnId).catch(async (err) => {
      log.error({ err }, 'LLM stream crashed');
      if (this.active?.turnId !== turnId) return;
      this.cfg.state.setError((err as Error).message);
      this.cfg.state.transition('error', 'llm crash');
      await this.cfg.bus.emit('pipeline.error', { error: err as Error, recoverable: true });
      await this.endTurn('llm-error');
    });
  }

  private async runLLM(turnId: string): Promise<void> {
    const turn = this.active;
    if (!turn || turn.turnId !== turnId) return;
    // An interrupt can replace `this.active` during any await below, so the
    // rest of this method works on `turn` and stops once it is superseded.
    const superseded = () => this.active !== turn || turn.token.isCancelled;
    turn.llmStarted = true;
    if (turn.partialText) {
      await this.cfg.bus.emit('stt.final', { turnId, text: turn.partialText });
    }
    const userText = withoutName(`${turn.finalText} ${turn.partialText}`.trim());
    if (!userText) return;
    const past = this.visibleHistory();
    this.cfg.gate.beginTurn(turnId, userText, past.flatMap((m) => m.scopes ?? []));

    // Close STT — we have what we need; saves tokens during long replies.
    try {
      await turn.stt.close();
    } catch {}
    if (superseded()) return;

    this.cfg.state.transition('thinking', 'llm start');

    const skill = this.cfg.skills?.context(userText) ?? '';
    // Neither depends on the other, so the turn only waits for the slower one.
    const [agentId, memorySnippet] = await Promise.all([
      // A skill needs the agent that has every tool, so there is nothing to choose.
      skill ? ('orchestrator' as const) : this.chooseAgent(turnId, userText, turn.token),
      this.recall(turnId, userText),
    ]);
    if (superseded()) return;
    const agent = AGENTS[agentId];
    const canvas = this.cfg.canvas?.context(turnId);
    const effort = await this.pickEffort(turnId, userText);
    this.cfg.canvas?.settleQuestions();

    this.history.push({ role: 'user', content: userText, ts: Date.now() });

    const messages: MessageParam[] = this.visibleHistory().map((m) => ({
      role: m.role === 'system' ? 'user' : m.role,
      content: m.content,
    }));

    const tools = this.cfg.registry.describe({ tags: agent.toolTags });

    if (turn.tts && !turn.tts.opensEarly) {
      try {
        await turn.tts.open(turn.token);
        await this.cfg.bus.emit('tts.start', { turnId, sampleRate: turn.tts.pcmSampleRate });
      } catch (err) {
        await this.dropTts(turn, err as Error);
      }
      if (superseded()) return;
    }

    let assembledText = '';

    try {
      const stream = this.cfg.llm.run({
        model: agent.model,
        system: buildSystem(agent),
        context: [this.situation(), memorySnippet, canvas, skill || this.otherSkills()].filter(Boolean).join('\n\n'),
        messages,
        temperature: agent.temperature,
        effort,
        maxTokens: agent.maxTokens ?? this.cfg.maxTokens,
        tools,
        registry: this.cfg.registry,
        toolContext: { sessionId: this.cfg.state.sessionId, turnId, token: turn.token },
        maxToolIterations: 12,
        token: turn.token,
      });

      for await (const ev of stream) {
        if (superseded()) break;
        await this.handleStreamEvent(ev, turnId, async (delta) => {
          assembledText += delta;
          this.cfg.state.transition('speaking', 'text delta');
          turn.tts?.feedSentenceAware(delta);
        });
      }
    } catch (err) {
      if (err instanceof CancellationError) {
        log.info({ turnId }, 'LLM cancelled');
      } else {
        throw err;
      }
    }

    if (assembledText.length > 0) {
      const scopes = this.cfg.gate.readIn(turnId);
      this.history.push({ role: 'assistant', content: assembledText, ts: Date.now(), scopes });
    }

    if (superseded()) return;

    if (turn.tts) {
      await turn.tts.finish();
      if (superseded()) return;
      await this.cfg.bus.emit('tts.end', { turnId });
      await this.endTurn('complete');
    } else {
      // No TTS — end immediately.
      await this.cfg.bus.emit('tts.end', { turnId });
      await this.endTurn('text-only');
    }

    this.compactHistory();
  }

  /** What was said so far, without answers whose permission has ended since. */
  private visibleHistory(): AgentMessage[] {
    return this.history.map((m) =>
      (m.scopes ?? []).every((s) => this.cfg.gate.has(s))
        ? m
        : { ...m, content: '(Removed: the permission for the personal data in this answer has ended.)', scopes: [] },
    );
  }

  private situation(): string {
    const now = new Date().toLocaleString('en-IN', { dateStyle: 'full', timeStyle: 'short' });
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const locked = this.cfg.gate.has('memory')
      ? ''
      : '\nLong-term memory is locked. memory_recall and memory_remember will ask the user to unlock it.';
    return `Now: ${now} (${zone}).${locked}`;
  }

  private async pickEffort(turnId: string, userText: string): Promise<Effort> {
    const skill = this.cfg.skills?.effort;
    // Answers to Friday's own questions belong to the request before; their wording says nothing.
    const wanted = this.cfg.canvas?.asking ? this.lastEffort : chooseEffort(userText);
    const effort = skill === 'low' ? 'low' : atLeast(wanted, skill ?? 'low');
    this.lastEffort = effort;
    log.info({ turnId, effort }, 'effort');
    if (effort !== 'low') {
      const label = effort === 'high' ? 'Thinking hard about this one' : 'Taking a little more care';
      await this.step(turnId, { id: 'effort', label, status: 'done' });
    }
    return effort;
  }

  private otherSkills(): string {
    const names = this.cfg.skills?.skills.map((s) => s.name) ?? [];
    return names.length ? `Skills you can open with skill_open when one fits: ${names.join(', ')}.` : '';
  }

  /** Keep the history short; what is dropped may become long-term memories. */
  private compactHistory(): void {
    const before = this.history;
    const length = before.length;
    const drop = (count: number) => {
      // Turns may have been added meanwhile, so drop only what was compacted.
      if (count > 0 && this.history === before) this.history = this.history.slice(count);
    };
    if (!this.cfg.gate.has('memory')) {
      drop(length - MAX_UNSAVED_HISTORY);
      return;
    }
    // Answers written from email, files and so on never become memories.
    const safe = this.visibleHistory().map((m) =>
      (m.scopes ?? []).some((s) => s !== 'memory') ? { ...m, content: '(private)' } : m,
    );
    void this.cfg.summariser
      .compact(this.cfg.state.sessionId, safe)
      .then((kept) => drop(length - kept.length))
      .catch((err) => log.warn({ err }, 'compaction failed'));
  }

  /** Say something outside a turn, such as a reminder. Skipped while busy or muted. */
  async announce(id: string, text: string): Promise<void> {
    if (this.active || !this.voiceEnabled || !this.cfg.createTts) return;
    this.announcement?.interrupt();
    const tts = this.cfg.createTts();
    this.announcement = tts;
    let failed = false;
    const fail = async (err: Error) => {
      if (failed || this.announcement !== tts) return;
      failed = true;
      await this.cfg.bus.emit('tts.failed', { turnId: id, reason: err.message });
    };
    tts.on(async (ev) => {
      if (this.announcement !== tts) return;
      if (ev.type === 'audio') await this.cfg.bus.emit('tts.frame', { turnId: id, pcm: ev.pcm });
      else if (ev.type === 'error') await fail(ev.error);
    });
    try {
      await tts.open();
      tts.feedSentenceAware(text);
      await tts.finish();
    } catch (err) {
      await fail(err as Error);
    }
    if (this.announcement === tts) this.announcement = null;
  }

  private wireTts(turn: ActiveTurn, tts: TTSSession): void {
    const { turnId } = turn;
    tts.on(async (ev) => {
      if (this.active !== turn) return;
      if (ev.type === 'audio') await this.cfg.bus.emit('tts.frame', { turnId, pcm: ev.pcm });
      else if (ev.type === 'error') await this.dropTts(turn, ev.error);
    });
    if (tts.opensEarly) {
      tts.open(turn.token).catch((err) => this.dropTts(turn, err as Error));
    }
  }

  /**
   * Give up on server speech for this turn. `turn.tts` must become null, or the
   * end of `runLLM` would wait on a dead connection.
   */
  private async dropTts(turn: ActiveTurn, err: Error): Promise<void> {
    if (this.active !== turn || !turn.tts) return;
    const { tts } = turn;
    turn.tts = null;
    tts.interrupt();
    log.warn(`speech failed, the browser will speak instead. Reason: ${err.message}`);
    await this.cfg.bus.emit('tts.failed', { turnId: turn.turnId, reason: err.message });
  }

  private async chooseAgent(
    turnId: string,
    userText: string,
    token: CancellationToken,
  ): Promise<AgentId> {
    const startedAt = performance.now();
    const step = { id: 'route', label: 'Choosing the best approach' };
    if (this.cfg.llm.supportsRouting) await this.step(turnId, { ...step, status: 'running' });
    try {
      const { agent, reason } = await this.cfg.router.route(userText, token.toAbortSignal());
      if (!token.isCancelled) await this.cfg.bus.emit('agent.route', { turnId, agent, reason });
      if (this.cfg.llm.supportsRouting) {
        await this.step(turnId, { ...step, status: 'done', result: AGENTS[agent].name, ms: since(startedAt) });
      }
      return agent;
    } catch (err) {
      log.warn({ err }, 'router failed; orchestrator fallback');
      if (this.cfg.llm.supportsRouting) {
        await this.step(turnId, { ...step, status: 'failed', ms: since(startedAt) });
      }
      return 'orchestrator';
    }
  }

  /** Long-term memories relevant to `userText`; empty when unavailable. */
  private async recall(turnId: string, userText: string): Promise<string> {
    // Without permission nothing is read, and a chat should not begin with a question.
    if (!this.cfg.gate.has('memory') || Date.now() < this.memoryRetryAt) return '';
    const startedAt = performance.now();
    const step = { id: 'memory', label: 'Checking memory' };
    await this.step(turnId, { ...step, status: 'running' });
    const hits = await this.searchMemory(userText);
    const ms = since(startedAt);
    if (!hits) {
      await this.step(turnId, { ...step, status: 'failed', result: 'Not available', ms });
      return '';
    }
    const found = hits.length === 1 ? '1 related note' : `${hits.length} related notes`;
    await this.step(turnId, { ...step, status: 'done', result: hits.length ? found : 'Nothing related', ms });
    if (hits.length === 0) return '';
    this.cfg.gate.markRead(turnId, 'memory');
    return 'Relevant memories:\n' + hits.map((h, i) => `${i + 1}. ${h.text}`).join('\n');
  }

  /** Null when the search failed. */
  private async searchMemory(text: string): Promise<SearchHit[] | null> {
    let hits: SearchHit[] | null = null;
    try {
      hits = await this.cfg.store.search(text, { limit: 4 });
    } catch (err) {
      // Every turn waits for this call, so don't repeat one that just failed.
      this.memoryRetryAt = Date.now() + MEMORY_RETRY_MS;
      // The full error only matters when debugging; say it once, in one line.
      log.debug({ err }, 'memory search failed');
      if (this.memoryAvailable) {
        log.warn(`long-term memory is off, everything else works. Reason: ${memoryProblem(err)}`);
      }
    }
    const available = hits !== null;
    if (available !== this.memoryAvailable) {
      this.memoryAvailable = available;
      await this.cfg.bus.emit('memory.status', { available });
    }
    return hits;
  }

  private async step(turnId: string, step: TurnStep): Promise<void> {
    if (this.active?.turnId === turnId) await this.cfg.bus.emit('turn.step', { turnId, step });
  }

  private async handleStreamEvent(
    ev: StreamEvent,
    turnId: string,
    onTextDelta: (text: string) => void | Promise<void>,
  ): Promise<void> {
    if (!this.active || this.active.turnId !== turnId) return;
    switch (ev.type) {
      case 'text_delta': {
        const text = this.active.needsSpace && !/^\s/.test(ev.text) ? ` ${ev.text}` : ev.text;
        this.active.needsSpace = false;
        this.active.said = text;
        this.cfg.state.appendAssistantText(text);
        await this.cfg.bus.emit('assistant.delta', { turnId, text });
        await onTextDelta(text);
        break;
      }
      case 'tool_start': {
        // Say "let me check" now, not after the tool is done.
        this.active.tts?.flush();
        this.active.needsSpace = /\S$/.test(this.active.said);
        const summary: ToolCallSummary = { id: ev.id, name: ev.name, status: 'pending' };
        this.cfg.state.upsertToolCall(summary);
        this.cfg.state.transition('tool_calling', 'tool_start');
        await this.cfg.bus.emit('tool.update', { turnId, tool: summary });
        break;
      }
      case 'tool_done': {
        const summary: ToolCallSummary = {
          id: ev.id,
          name: ev.name,
          status: 'running',
          inputPreview: previewJson(ev.input),
        };
        this.cfg.state.upsertToolCall(summary);
        await this.cfg.bus.emit('tool.update', { turnId, tool: summary });
        break;
      }
      case 'tool_result': {
        const summary: ToolCallSummary = {
          id: ev.id,
          name: ev.name,
          status: ev.ok ? 'success' : 'error',
          outputPreview: previewJson(ev.output),
          durationMs: ev.durationMs,
        };
        this.cfg.state.upsertToolCall(summary);
        await this.cfg.bus.emit('tool.update', { turnId, tool: summary });
        // After tools, Claude loops again — transition back to thinking until next delta.
        this.cfg.state.transition('thinking', 'tool_result');
        break;
      }
      case 'message_complete':
        await this.cfg.bus.emit('assistant.done', { turnId, text: ev.finalText });
        break;
      case 'error':
        await this.cfg.bus.emit('pipeline.error', { error: ev.error, recoverable: true });
        break;
    }
  }

  /**
   * Hard interrupt — user spoke over the assistant. Cancels Claude, kills
   * TTS, drops in-flight tool calls, transitions to interrupted then idle.
   */
  async interrupt(reason: 'user_voice' | 'manual' | 'wake'): Promise<void> {
    if (!this.active) return;
    const turnId = this.active.turnId;
    this.cfg.interrupts.fire(reason);
    try {
      this.active.tts?.interrupt();
    } catch {}
    try {
      await this.active.stt.close();
    } catch {}
    this.cfg.state.transition('interrupted', reason);
    await this.cfg.bus.emit('tts.end', { turnId });
    await this.endTurn(reason);
  }

  private async endTurn(reason: string): Promise<void> {
    if (!this.active) return;
    const turnId = this.active.turnId;
    this.cfg.interrupts.disarm(turnId);
    this.active.tts?.interrupt();
    void this.active.stt.close().catch(() => {});
    this.active = null;
    if (this.cfg.state.phase !== 'idle') {
      try {
        this.cfg.state.transition('idle', `endTurn:${reason}`);
      } catch {
        this.cfg.state.reset();
      }
    }
  }

  async shutdown(): Promise<void> {
    if (this.active) {
      this.cfg.interrupts.fire('manual');
      try {
        this.active.tts?.interrupt();
      } catch {}
      try {
        await this.active.stt.close();
      } catch {}
      this.active = null;
    }
  }
}

function memoryProblem(err: unknown): string {
  const { name, message } = err as Error;
  return /UnrecognizedClient|InvalidSignature|ExpiredToken|AccessDenied/.test(name)
    ? `AWS rejected the keys in .env (${message})`
    : message || name;
}

const since = (startedAt: number): number => Math.round(performance.now() - startedAt);

const MAX_PREVIEW = 1500;
const MAX_PREVIEW_STRING = 200;

/** Shortens long strings inside the value, so the preview stays valid JSON. */
function previewJson(v: unknown): string {
  try {
    let value = v;
    if (typeof v === 'string') {
      try {
        value = JSON.parse(v);
      } catch {}
    }
    const s = JSON.stringify(value, (_key, x) =>
      typeof x === 'string' && x.length > MAX_PREVIEW_STRING ? x.slice(0, MAX_PREVIEW_STRING) + '…' : x,
    );
    return s.length > MAX_PREVIEW ? s.slice(0, MAX_PREVIEW) + '…' : s;
  } catch {
    return String(v).slice(0, MAX_PREVIEW_STRING);
  }
}
