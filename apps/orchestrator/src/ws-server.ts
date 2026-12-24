import { WebSocketServer, WebSocket } from 'ws';
import { nanoid } from 'nanoid';
import {
  EventBus,
  base64ToInt16,
  decodeEvent,
  encodeEvent,
  getLogger,
  int16ToBase64,
  type ClientToServer,
  type Alert,
  type PermissionStatus,
  type Scope,
  type ServerToClient,
  SCOPES,
} from '@friday/shared';
import type { Pipeline, PipelineEvents } from './pipeline.js';
import type { FridayStateMachine } from './state-machine.js';
import { placeInfo } from '@friday/tools';
import type { CanvasStore, PermissionGate, Planner, Researcher, SkillBook, UIEventMap } from '@friday/tools';
import type { PhoneLink } from './phone-link.js';
import type { MeetingRecorder } from './meeting.js';
import type { WakeWordDetector } from './wake-word.js';
import { createStatsSampler } from './system-stats.js';

const log = getLogger('orchestrator:ws');
const STATS_INTERVAL_MS = 2000;
const SCREEN_WAIT_MS = 60_000;
const MAX_SCREEN_CHARS = 6_000_000;

export interface WSServerOptions {
  host: string;
  port: number;
  state: FridayStateMachine;
  pipeline: Pipeline;
  pipelineBus: EventBus<PipelineEvents>;
  uiBus: EventBus<UIEventMap>;
  /** Shown in the renderer's link panel. */
  llm: { provider: string; model: string };
  voice: { stt: string; tts: string | null };
  /** Pages that may connect. Any other website open in the browser is refused. */
  allowedOrigins: string[];
  gate: PermissionGate;
  /** Kinds of personal data that are set up. */
  ready: Set<Scope>;
  planner: Planner;
  researcher: Researcher | null;
  meeting: MeetingRecorder;
  wakeWord: WakeWordDetector;
  canvas: CanvasStore;
  skills: SkillBook;
  phone: PhoneLink;
  /** Shown in the renderer's list of abilities. */
  tools: Array<{ name: string; description: string }>;
}

/**
 * WebSocket server for the browser page, and for a paired phone. ONE device
 * owns the conversation at a time: whichever started the last turn. Turn events
 * go only there; alerts and settings go to all.
 */
export class WSServer {
  private wss: WebSocketServer | null = null;
  private clients = new Set<WebSocket>();
  private phones = new WeakSet<WebSocket>();
  private muted = new WeakSet<WebSocket>();
  private owner: WebSocket | null = null;
  private subs: Array<{ unsubscribe(): void }> = [];
  private screenRequests = new Map<string, (jpegBase64: string | null) => void>();
  private statsTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: WSServerOptions) {}

  async start(): Promise<void> {
    this.wss = new WebSocketServer({
      host: this.opts.host,
      port: this.opts.port,
      maxPayload: 16_000_000,
      // A click on "Allow" reaches the server through this socket, so a website
      // that could open it could give itself permission.
      verifyClient: ({ origin }: { origin?: string }) => {
        const ok = origin !== undefined && this.opts.allowedOrigins.includes(origin);
        if (!ok) log.warn({ origin }, 'connection refused: not a page listed in FRIDAY_ALLOWED_ORIGINS');
        return ok;
      },
    });
    this.wss.on('connection', (ws) => this.handleConnection(ws));
    this.opts.phone.onConnect = (ws) => {
      this.phones.add(ws);
      this.handleConnection(ws);
    };
    this.wss.on('error', (err) => log.error({ err }, 'wss error'));

    // Wait for listening, but reject on bind error (e.g. EADDRINUSE) so the
    // orchestrator exits with a clear failure instead of hanging forever.
    await new Promise<void>((resolve, reject) => {
      const onListening = () => {
        this.wss!.off('error', onError);
        const addr = this.wss!.address();
        log.info({ addr }, 'ws server listening');
        resolve();
      };
      const onError = (err: Error) => {
        this.wss!.off('listening', onListening);
        reject(err);
      };
      this.wss!.once('listening', onListening);
      this.wss!.once('error', onError);
    });

    this.wireEvents();

    const sample = createStatsSampler();
    this.statsTimer = setInterval(() => {
      if (this.clients.size > 0) this.broadcast({ type: 'server.system', ...sample() });
    }, STATS_INTERVAL_MS);
  }

  async stop(): Promise<void> {
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = null;
    for (const s of this.subs) s.unsubscribe();
    this.subs = [];
    for (const ws of this.clients) {
      try {
        ws.close(1000, 'shutdown');
      } catch {}
    }
    this.clients.clear();
    await new Promise<void>((resolve) => (this.wss ? this.wss.close(() => resolve()) : resolve()));
    this.wss = null;
  }

  broadcast(ev: ServerToClient): void {
    const data = encodeEvent(ev);
    for (const ws of this.clients) this.sendTo(ws, data);
  }

  private toOwner(ev: ServerToClient): void {
    this.sendTo(this.owner, encodeEvent(ev));
  }

  private sendTo(ws: WebSocket | null, data: string): void {
    if (ws?.readyState === WebSocket.OPEN) ws.send(data);
  }

  /** A turn starts on this device, so it gets the answer. */
  private own(ws: WebSocket): void {
    if (this.owner !== ws) {
      this.toOwner({ type: 'server.phase', phase: 'idle', turnId: null });
      this.owner = ws;
    }
    this.opts.pipeline.voiceEnabled = !this.muted.has(ws);
  }

  /** Someone at the computer, who can click "Allow". */
  get hasComputer(): boolean {
    return [...this.clients].some((ws) => !this.phones.has(ws));
  }

  private get skillList(): ServerToClient {
    const skills = this.opts.skills.skills.map(({ name, title, example, icon }) => ({ name, title, example, icon }));
    return { type: 'server.skills', skills };
  }

  /** The address, code and paired phones are shown only at the computer. */
  private sendPhone(): void {
    const data = encodeEvent({ type: 'server.phone', phone: this.opts.phone.status });
    for (const ws of this.clients) if (!this.phones.has(ws)) this.sendTo(ws, data);
  }

  listeningChanged(stt: string, problem: string | null): void {
    this.opts.voice.stt = stt;
    this.broadcast({ type: 'server.listening', stt, problem });
  }

  get hasClient(): boolean {
    return this.clients.size > 0;
  }

  /** Ask the page for a picture of whatever the user picks. */
  captureScreen(): Promise<string> {
    if (!this.owner || this.phones.has(this.owner)) return Promise.reject(new Error('The screen can only be shared from the computer.'));
    const id = nanoid(16);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(null), SCREEN_WAIT_MS);
      const done = (jpeg: string | null) => {
        clearTimeout(timer);
        if (!this.screenRequests.delete(id)) return;
        if (jpeg) resolve(jpeg);
        else reject(new Error('The user did not share their screen.'));
      };
      this.screenRequests.set(id, done);
      this.toOwner({ type: 'server.screen.request', id });
    });
  }

  alert(alert: Alert): void {
    this.broadcast({ type: 'server.alert', alert });
    // Nobody wants a voice cutting into a meeting that is being written down.
    if (!this.opts.meeting.active) {
      void this.opts.pipeline.announce(`alert:${alert.id}`, `${alert.title}. ${alert.body}`);
    }
  }

  private get permissions(): PermissionStatus[] {
    const { gate, ready } = this.opts;
    return (Object.keys(SCOPES) as Scope[]).map((scope) => ({
      scope,
      ready: ready.has(scope),
      expiresAt: gate.expiresAt(scope),
    }));
  }

  private wireEvents() {
    const { gate, planner, meeting, researcher, skills, phone } = this.opts;
    this.subs.push(
      skills.bus.on('changed', ({ active }) => this.broadcast({ type: 'server.skill', active })),
      skills.bus.on('list', () => this.broadcast(this.skillList)),
      phone.bus.on('changed', () => this.sendPhone()),
      gate.bus.on('ask', (ask) => this.broadcast({ type: 'server.permission.ask', ask })),
      gate.bus.on('closed', ({ id }) => this.broadcast({ type: 'server.permission.closed', id })),
      gate.bus.on('changed', () =>
        this.broadcast({ type: 'server.permissions', permissions: this.permissions }),
      ),
      planner.bus.on('changed', () =>
        this.broadcast({ type: 'server.upcoming', items: planner.upcoming }),
      ),
      planner.bus.on('alert', (a) => this.alert(a)),
      meeting.bus.on('status', (s) => this.broadcast({ type: 'server.meeting', ...s })),
      meeting.bus.on('alert', (a) => this.alert(a)),
      meeting.bus.on('notes', (n) => this.opts.uiBus.emit('ui.show_report', { ...n, sources: [] })),
    );
    if (researcher) {
      this.subs.push(
        researcher.bus.on('alert', (a) => this.alert(a)),
        researcher.bus.on('progress', ({ text }) => this.broadcast({ type: 'server.research', text })),
        researcher.bus.on('report', (r) =>
          this.opts.uiBus.emit('ui.show_report', { id: r.id, title: r.question, body: r.body, sources: r.sources }),
        ),
      );
    }

    const { state, pipelineBus, uiBus } = this.opts;

    this.subs.push(
      state.bus.on('state', (s) => this.toOwner({ type: 'server.state', state: s })),
      state.bus.on('phase', ({ phase, turnId }) =>
        this.toOwner({ type: 'server.phase', phase, turnId }),
      ),
    );

    this.subs.push(
      pipelineBus.on('stt.partial', ({ turnId, text }) =>
        this.toOwner({
          type: 'server.transcript',
          turnId,
          segment: { text, isFinal: false, confidence: 0, startMs: 0, endMs: 0 },
        }),
      ),
      pipelineBus.on('stt.final', ({ turnId, text }) =>
        this.toOwner({
          type: 'server.transcript',
          turnId,
          segment: { text, isFinal: true, confidence: 0, startMs: 0, endMs: 0 },
        }),
      ),
      pipelineBus.on('assistant.delta', ({ turnId, text }) =>
        this.toOwner({ type: 'server.assistant.delta', text, turnId }),
      ),
      pipelineBus.on('assistant.done', ({ turnId, text }) =>
        this.toOwner({ type: 'server.assistant.message', text, turnId }),
      ),
      pipelineBus.on('tool.update', ({ turnId, tool }) =>
        this.toOwner({ type: 'server.tool.update', tool, turnId }),
      ),
      pipelineBus.on('turn.step', ({ turnId, step }) =>
        this.toOwner({ type: 'server.step', turnId, step }),
      ),
      pipelineBus.on('memory.status', ({ available }) =>
        this.toOwner({ type: 'server.memory', available }),
      ),
      pipelineBus.on('tts.start', ({ turnId, sampleRate }) =>
        this.toOwner({ type: 'server.tts.start', turnId, sampleRate, mime: 'audio/pcm' }),
      ),
      pipelineBus.on('tts.frame', ({ turnId, pcm }) => {
        const b64 = int16ToBase64(pcm);
        this.toOwner({ type: 'server.tts.frame', turnId, pcmBase64: b64, seq: 0 });
      }),
      pipelineBus.on('tts.end', ({ turnId }) =>
        this.toOwner({ type: 'server.tts.end', turnId }),
      ),
      pipelineBus.on('tts.failed', ({ turnId, reason }) =>
        this.toOwner({ type: 'server.tts.failed', turnId, reason }),
      ),
      pipelineBus.on('pipeline.error', ({ error, recoverable }) =>
        this.toOwner({ type: 'server.error', message: error.message, recoverable }),
      ),
    );

    // UI events from tools: re-encode as assistant.message so we don't bloat
    // the typed channel; the renderer reads `ui.*` via a dedicated channel
    // delivered as JSON in `server.tool.update`'s outputPreview. We also
    // forward them as discrete events for the renderer to surface.
    this.subs.push(
      uiBus.onAny((name, payload) => {
        // Files and pictures can be large; only the device in use needs them.
        this.sendTo(this.owner, JSON.stringify({ type: 'ui.event', name, payload }));
      }),
    );
  }

  private handleConnection(ws: WebSocket) {
    const clientId = nanoid(8);
    log.info({ clientId }, 'client connected');
    this.clients.add(ws);
    if (this.owner?.readyState !== WebSocket.OPEN) this.own(ws);

    const hello: ServerToClient = {
      type: 'server.hello',
      sessionId: this.opts.state.sessionId,
      serverTime: Date.now(),
      llm: this.opts.llm,
      voice: this.opts.voice,
      device: this.phones.has(ws) ? 'phone' : 'computer',
      tools: this.opts.tools,
      memory: this.opts.pipeline.memoryAvailable,
    };
    ws.send(encodeEvent(hello));
    // immediately push current state so the renderer can hydrate.
    ws.send(encodeEvent({ type: 'server.state', state: this.opts.state.snapshot() }));
    ws.send(encodeEvent({ type: 'server.permissions', permissions: this.permissions }));
    ws.send(encodeEvent({ type: 'server.upcoming', items: this.opts.planner.upcoming }));
    ws.send(encodeEvent({ type: 'server.meeting', ...this.opts.meeting.status }));
    ws.send(encodeEvent(this.skillList));
    ws.send(encodeEvent({ type: 'server.skill', active: this.opts.skills.status }));
    if (this.opts.canvas.current && this.owner === ws) {
      ws.send(JSON.stringify({ type: 'ui.event', name: 'ui.canvas', payload: { canvas: this.opts.canvas.current } }));
    }
    if (!this.phones.has(ws)) ws.send(encodeEvent({ type: 'server.phone', phone: this.opts.phone.status }));
    for (const ask of this.opts.gate.open) ws.send(encodeEvent({ type: 'server.permission.ask', ask }));

    ws.on('message', async (raw) => {
      try {
        const msg = decodeEvent<ClientToServer>(raw as Buffer);
        await this.handleClientMessage(ws, msg);
      } catch (err) {
        log.warn({ err }, 'bad client message');
      }
    });

    ws.on('close', () => {
      this.clients.delete(ws);
      if (this.owner === ws) {
        this.owner = null;
        const next = [...this.clients].at(-1);
        if (next) this.own(next);
      }
      // The microphone went with the page, so there is nothing left to write down.
      if (!this.hasClient && this.opts.meeting.active) void this.opts.meeting.stop();
      log.info({ clientId }, 'client disconnected');
    });

    ws.on('error', (err) => log.warn({ err, clientId }, 'client socket error'));
  }

  private async handleClientMessage(ws: WebSocket, msg: ClientToServer): Promise<void> {
    const phone = this.phones.has(ws);
    switch (msg.type) {
      case 'client.hello':
        log.debug({ caps: msg.capabilities }, 'client hello');
        break;
      case 'client.ping':
        ws.send(encodeEvent({ type: 'server.pong', ts: msg.ts }));
        break;
      case 'client.wake':
        log.info({ keyword: msg.keyword }, 'wake fired');
        this.own(ws);
        this.opts.pipeline.expectTurn();
        // If we're speaking, treat wake as interrupt + immediate new turn.
        if (this.opts.state.phase === 'speaking' || this.opts.state.phase === 'thinking') {
          await this.opts.pipeline.interrupt('wake');
        }
        await this.opts.pipeline.beginTurn();
        break;
      case 'client.audio.start':
        this.own(ws);
        if (!this.opts.pipeline.currentTurn) {
          // Tolerate: client sent audio without prior wake (manual button).
          await this.opts.pipeline.beginTurn();
        }
        break;
      case 'client.audio.frame': {
        if (this.owner !== ws) break;
        const frame = base64ToInt16(msg.pcmBase64);
        this.opts.pipeline.pushAudio(frame);
        break;
      }
      case 'client.audio.end':
        if (this.owner !== ws) break;
        await this.opts.pipeline.finishAudio();
        break;
      case 'client.interrupt':
        if (this.owner !== ws) break;
        await this.opts.pipeline.interrupt(msg.reason === 'wake' ? 'wake' : msg.reason);
        break;
      case 'client.text': {
        // Manual text input (no audio path).
        log.info({ chars: msg.text.length }, 'client.text received');
        this.own(ws);
        if (this.opts.pipeline.currentTurn) {
          await this.opts.pipeline.interrupt('manual');
        }
        await this.opts.pipeline.beginTurn({ audio: false });
        // Inject the text directly into the pipeline's active turn so the
        // endpoint check sees it (state.appendFinalTranscript alone doesn't
        // populate the pipeline's per-turn finalText).
        this.opts.pipeline.injectText(msg.text);
        await this.opts.pipeline.finishAudio();
        break;
      }
      case 'client.tts.ended':
        // Renderer confirms playback drained — no-op server-side for now.
        break;
      case 'client.permission.answer':
        // A phone can be lying around, and its connection is easier to imitate.
        if (!phone || !msg.allow) this.opts.gate.answer(msg.id, msg.allow);
        break;
      case 'client.permission.set':
        if (!phone || msg.allow !== true) this.opts.gate.set(msg.scope, msg.allow === true);
        break;
      case 'client.upcoming.cancel':
        this.opts.planner.cancel(msg.id);
        break;
      case 'client.screen': {
        const jpeg = msg.jpegBase64;
        const valid = typeof jpeg === 'string' && jpeg.length < MAX_SCREEN_CHARS && jpeg.startsWith('/9j/');
        this.screenRequests.get(msg.id)?.(valid ? jpeg : null);
        break;
      }
      case 'client.hotword': {
        const matched = await this.opts.wakeWord.heard(base64ToInt16(msg.pcmBase64));
        ws.send(encodeEvent({ type: 'server.hotword', id: msg.id, matched }));
        break;
      }
      case 'client.hotword.warm':
        this.opts.wakeWord.warm().then(
          () => ws.send(encodeEvent({ type: 'server.hotword.ready', error: null })),
          (err: Error) => ws.send(encodeEvent({ type: 'server.hotword.ready', error: err.message })),
        );
        break;
      case 'client.meeting.start':
        if (!phone) await this.opts.meeting.start();
        break;
      case 'client.meeting.audio':
        this.opts.meeting.push(base64ToInt16(msg.pcmBase64));
        break;
      case 'client.meeting.stop':
        await this.opts.meeting.stop();
        break;
      case 'client.voice':
        if (msg.enabled) this.muted.delete(ws);
        else this.muted.add(ws);
        if (this.owner === ws) this.opts.pipeline.voiceEnabled = msg.enabled;
        break;
      case 'client.canvas':
        if (msg.open === null) this.opts.canvas.close();
        else this.opts.canvas.open(msg.open);
        break;
      case 'client.say':
        await this.opts.pipeline.announce(`say:${msg.id}`, String(msg.text).slice(0, 700));
        ws.send(encodeEvent({ type: 'server.said', id: msg.id }));
        break;
      case 'client.tour':
        this.opts.canvas.tourPausedAt = msg.pausedAt === null ? null : String(msg.pausedAt).slice(0, 120);
        break;
      case 'client.place': {
        const info = await placeInfo(String(msg.name).slice(0, 120), Number(msg.lat), Number(msg.lon)).catch(() => null);
        ws.send(encodeEvent({ type: 'server.place', name: msg.name, info }));
        break;
      }
      case 'client.skill.stop':
        this.opts.skills.close();
        break;
      case 'client.phone': {
        if (phone) break;
        const link = this.opts.phone;
        if (msg.action === 'on') await link.turnOn();
        else if (msg.action === 'off') link.turnOff();
        else if (msg.action === 'code') await link.newCode();
        else if (msg.action === 'forget') link.forgetDevices();
        break;
      }
      case 'client.reset':
        await this.opts.pipeline.interrupt('manual');
        this.opts.pipeline.clearHistory();
        this.opts.canvas.close();
        this.opts.skills.close();
        this.opts.state.reset();
        break;
    }
  }
}

