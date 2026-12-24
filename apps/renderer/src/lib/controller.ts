import type { Alert, ClientToServer, FridayPhase, MapCommand, Scope } from '@friday/shared';
import { deriveMode, useFridayStore } from './state-store';
import { WSClient } from './ws-client';
import { AudioBridge } from './audio-bridge';
import { BrowserTTS } from './browser-tts';
import { markWord, signals } from './signals';
import { playCue } from './sounds';
import { activity } from './activity';
import { playAmbience } from './ambience';
import { forgetMapMoves, moveMap } from './map-bus';
import { Tour } from './tour';
import { MeetingAudio, type MeetingSource } from './meeting';
import { takeScreenPicture } from './screen';

export type TTSMode = 'browser' | 'server';

export interface ControllerOptions {
  orchestratorUrl: string;
  accessKey: string;
  keyword?: string;
  /**
   * Who speaks. Unset follows the server: its voice when it has one, otherwise
   * the free Web Speech API. "browser" and "server" force one of them.
   */
  ttsMode?: TTSMode;
  /** Optional preferred OS voice URI for browser TTS. */
  ttsVoiceURI?: string;
}

const store = () => useFridayStore.getState();

/** How long after an answer the user can just keep talking. */
const FOLLOW_UP_MS = 8000;
/** Let the last of Friday's own voice fade before listening again. */
const ECHO_MS = 350;

/**
 * Top-level controller: opens the WS, dispatches inbound events into the
 * store, drives audio playback (server PCM frames or browser speechSynthesis).
 * Owned by App.tsx via a single effect.
 */
export class Controller {
  readonly ws: WSClient;
  readonly audio: AudioBridge;
  private readonly browserTts: BrowserTTS | null;
  private phase: FridayPhase = 'idle';
  private thinkingSince = 0;
  /** Whether anything was heard in the current voice turn. */
  private heard = false;
  private stopRequested = false;
  private readonly ttsMode: TTSMode | undefined;
  private serverVoice = false;
  private turnId = '';
  /** Turn that was stopped here; speech for it may still be on its way. */
  private stoppedTurn = '';
  /** Turn whose server speech broke, so the browser speaks it. */
  private fallbackTurn = '';
  private audioTurn = '';
  private writtenTurn = '';
  readonly tour = new Tour({
    speak: (text, done) => this.sayAloud(text, done),
    silence: () => this.hush(),
    paused: (pausedAt) => this.ws.send({ type: 'client.tour', pausedAt }),
  });
  /** Something being said outside a turn, and what to do after it. */
  private saying: { id: string; text: string; sent: boolean; done: () => void } | null = null;
  private readonly meeting: MeetingAudio;
  private spokenAlert: Alert | null = null;
  /** The current turn was spoken by the user, so they may want to keep talking. */
  private voiceTurn = false;
  private busyUntil = 0;
  private followUpTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(opts: ControllerOptions) {
    this.ttsMode = opts.ttsMode;

    this.ws = new WSClient({
      url: opts.orchestratorUrl,
      onEvent: (ev) => this.handleEvent(ev),
      onConnectionChange: (connected) => this.handleConnection(connected),
    });
    this.meeting = new MeetingAudio(this.ws);
    this.audio = new AudioBridge({
      listenFor: () => this.listenFor(),
      accessKey: opts.accessKey,
      keyword: opts.keyword,
      ws: this.ws,
      onWake: () => this.beginListening(),
      onMicError: (err) => this.handleMicError(err),
      isAudible: () => store().speaking,
      hold: (on) => this.browserTts?.hold(on),
      onPlayback: (speaking) => {
        if (store().speaking === speaking || this.browserTts?.isSpeaking) return;
        store().patch({ speaking });
        this.modeChanged();
      },
    });

    if (BrowserTTS.isSupported()) {
      this.browserTts = new BrowserTTS({
        voiceURI: opts.ttsVoiceURI,
        onWord: markWord,
        onSpeakingChange: (speaking) => {
          signals.speaking = speaking;
          store().patch({ speaking });
          this.modeChanged();
        },
      });
    } else {
      this.browserTts = null;
    }
  }

  async start() {
    this.ws.start();
    await this.audio.start();
  }

  async stop() {
    clearTimeout(this.followUpTimer);
    this.meeting.stop();
    this.browserTts?.cancel();
    playAmbience('off');
    await this.audio.stop();
    this.ws.stop();
  }

  /** Silence the current turn, including speech that has not arrived yet. */
  private hush() {
    this.saying = null;
    this.stoppedTurn = this.turnId;
    this.browserTts?.cancel();
    this.audio.silence();
  }

  /** Tell the server whether to make speech at all. */
  private announceVoice() {
    const enabled = store().settings.voice && this.ttsMode !== 'browser';
    this.ws.send({ type: 'client.voice', enabled });
  }

  private speaksLocally(turnId: string): boolean {
    if (!store().settings.voice || turnId === this.stoppedTurn) return false;
    return !this.serverVoice || turnId === this.fallbackTurn;
  }

  /** Start listening. Anything Friday is saying or doing is interrupted. */
  talk() {
    if (!store().connected) return;
    void this.audio.manualStart();
  }

  /** The one action that makes sense right now: talk, send what was said, or stop. */
  primaryAction() {
    const mode = deriveMode(store());
    if (mode === 'offline') return;
    if (mode === 'listening') this.finishTalking();
    else if (mode === 'idle' || mode === 'error') this.talk();
    else this.interrupt();
  }

  /** Send what was said so far without waiting for a pause. */
  finishTalking() {
    playCue('sent');
    void this.audio.finish();
  }

  interrupt() {
    if (['idle', 'offline', 'error'].includes(deriveMode(store()))) return;
    this.stopRequested = true;
    this.voiceTurn = false;
    this.heard = false;
    this.tour.pause();
    this.hush();
    playCue('stop');
    void this.audio.interrupt('manual');
  }

  reset() {
    this.tour.stop();
    this.stopRequested = true;
    this.hush();
    this.ws.send({ type: 'client.reset' });
    store().reset();
  }

  sendText(text: string): boolean {
    if (!text.trim() || !store().connected) return false;
    this.tour.pause();
    this.hush();
    store().patch({ lastError: null, hint: null });
    this.voiceTurn = false;
    playCue('sent');
    activity.begin(text.trim());
    this.ws.send({ type: 'client.text', text: text.trim() });
    return true;
  }

  toggleVoice() {
    store().toggle('voice');
    this.announceVoice();
    this.tour.pause();
    if (!store().settings.voice) this.hush();
  }

  // ---- tour of the map --------------------------------------------------

  private sayAloud(text: string, done: () => void) {
    const id = crypto.randomUUID().slice(0, 8);
    if (!store().settings.voice || !store().connected) {
      // Long enough to read it instead.
      setTimeout(done, 1800 + text.length * 60);
      return;
    }
    this.saying = { id, text, sent: false, done };
    if (this.speaksLocally(`say:${id}`)) this.sayLocally();
    else this.ws.send({ type: 'client.say', id, text });
  }

  private sayLocally() {
    if (!this.saying) return;
    if (!this.browserTts) {
      this.finishSaying();
      return;
    }
    this.saying.sent = true;
    this.browserTts.feed(this.saying.text);
    this.browserTts.flush();
  }

  private finishSaying() {
    const said = this.saying;
    this.saying = null;
    said?.done();
  }

  askPlace(place: { name: string; lat: number; lon: number }) {
    this.ws.send({ type: 'client.place', name: place.name, lat: place.lat, lon: place.lon });
  }

  private handleMap(command: MapCommand) {
    if (command.action === 'tour') this.tour.prepare(command.stops);
    else if (command.action === 'pause_tour') this.tour.pause();
    else if (command.action === 'continue_tour') this.tour.resume();
    else if (command.action === 'stop_tour') this.tour.stop();
    else moveMap(command);
  }

  // ---- canvas, skills, phone ---------------------------------------------

  openCanvas(id: string) {
    this.ws.send({ type: 'client.canvas', open: id });
  }

  closeCanvas() {
    this.tour.stop();
    store().patch({ canvas: null, canvasWide: false });
    this.ws.send({ type: 'client.canvas', open: null });
  }

  stopSkill() {
    this.ws.send({ type: 'client.skill.stop' });
  }

  phoneLink(action: Extract<ClientToServer, { type: 'client.phone' }>['action']) {
    this.ws.send({ type: 'client.phone', action });
  }

  /** Leave the microphone open and take everything said as meant for Friday. */
  async keepListening(on: boolean) {
    if (!on) {
      store().patch({ openMic: false });
      if (!store().settings.handsFree) await this.audio.stopAmbient();
      return;
    }
    try {
      await this.audio.startAmbient();
      store().patch({ openMic: true });
    } catch (err) {
      this.handleMicError(err as Error);
    }
  }

  // ---- permissions, screen, reminders, meetings -------------------------

  answerAsk(id: string, allow: boolean) {
    this.ws.send({ type: 'client.permission.answer', id, allow });
    store().patch({ asks: store().asks.filter((a) => a.id !== id) });
  }

  setPermission(scope: Scope, allow: boolean) {
    this.ws.send({ type: 'client.permission.set', scope, allow });
  }

  cancelUpcoming(id: string) {
    this.ws.send({ type: 'client.upcoming.cancel', id });
  }

  dismissAlert(id: string) {
    store().patch({ alerts: store().alerts.filter((a) => a.id !== id) });
    if (this.spokenAlert?.id === id && deriveMode(store()) === 'speaking') this.hush();
  }

  /** Take the picture Friday asked for, or refuse. */
  async shareScreen(allow: boolean) {
    const ask = store().screenAsk;
    if (!ask) return;
    store().patch({ screenAsk: null });
    const jpegBase64 = allow ? await takeScreenPicture().catch(() => null) : null;
    this.ws.send({ type: 'client.screen', id: ask.id, jpegBase64 });
  }

  private async screenRequested(id: string) {
    // The click on "Allow" is often recent enough to open the browser's picker.
    if (navigator.userActivation?.isActive) {
      const picture = await takeScreenPicture().catch((err: Error) => err);
      const blocked = picture instanceof Error && picture.name === 'InvalidStateError';
      if (!blocked) {
        this.ws.send({ type: 'client.screen', id, jpegBase64: picture instanceof Error ? null : picture });
        return;
      }
    }
    store().patch({ screenAsk: { id, expiresAt: Date.now() + 60_000 } });
    this.notify('Friday wants to look at your screen', 'Choose what to show, or cancel.');
  }

  async startMeeting(source: MeetingSource) {
    store().patch({ popup: null, lastError: null });
    try {
      await this.meeting.pick(source);
    } catch (err) {
      if ((err as Error).name !== 'NotAllowedError') this.fail((err as Error).message);
      return;
    }
    this.ws.send({ type: 'client.meeting.start' });
  }

  stopMeeting() {
    this.meeting.stop();
    this.ws.send({ type: 'client.meeting.stop' });
  }

  private meetingChanged(startedAt: number | null, text: string) {
    const was = store().meeting.startedAt;
    store().patch({ meeting: { startedAt, text } });
    if (startedAt === null) this.meeting.stop();
    else if (was === null) {
      this.meeting.start(() => this.stopMeeting()).catch((err) => {
        this.stopMeeting();
        this.handleMicError(err as Error);
      });
    }
  }

  private showAlert(alert: Alert) {
    store().patch({ alerts: [...store().alerts, alert] });
    playCue('alert');
    this.notify(alert.title, alert.body);
    const mode = deriveMode(store());
    if (store().meeting.startedAt !== null || (mode !== 'idle' && mode !== 'error')) return;
    this.spokenAlert = alert;
    if (this.speaksLocally(`alert:${alert.id}`)) this.speakAlert(alert);
  }

  private speakAlert(alert: Alert) {
    this.browserTts?.feed(`${alert.title}. ${alert.body}`);
    this.browserTts?.flush();
  }

  private notify(title: string, body: string) {
    if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
    const note = new Notification(title, { body, silent: true });
    note.onclick = () => {
      window.focus();
      note.close();
    };
  }

  // ---- hands-free -------------------------------------------------------

  toggleHandsFree() {
    store().toggle('handsFree');
    void this.applyHandsFree();
  }

  private async applyHandsFree() {
    if (!store().settings.handsFree) {
      store().patch({ handsFree: 'off' });
      if (!store().openMic) await this.audio.stopAmbient();
      return;
    }
    if (!store().connected || store().handsFree !== 'off') return;
    store().patch({ handsFree: 'loading' });
    try {
      await this.audio.startAmbient();
    } catch (err) {
      this.handsFreeFailed();
      this.handleMicError(err as Error);
      return;
    }
    this.ws.send({ type: 'client.hotword.warm' });
  }

  private handsFreeFailed() {
    if (store().settings.handsFree) store().toggle('handsFree');
    store().patch({ handsFree: 'off' });
    if (!store().openMic) void this.audio.stopAmbient();
  }

  private listenFor(): 'nothing' | 'name' | 'anything' | 'interruption' {
    const s = store();
    const mode = deriveMode(s);
    const named = s.handsFree === 'on' || s.handsFree === 'follow-up';
    if (!(named || s.openMic) || s.meeting.startedAt !== null) return 'nothing';
    if (mode === 'thinking' || mode === 'working' || mode === 'speaking') return 'interruption';
    if ((mode !== 'idle' && mode !== 'error') || Date.now() < this.busyUntil + ECHO_MS) return 'nothing';
    return s.openMic || s.handsFree === 'follow-up' ? 'anything' : 'name';
  }

  private modeChanged() {
    const s = store();
    const mode = deriveMode(s);
    activity.mode(mode);
    this.audio.modeIs(mode);
    if (mode === 'idle') {
      if (this.saying?.sent) this.finishSaying();
      this.tour.idle();
    }
    if (mode !== 'idle') {
      this.busyUntil = Date.now();
      clearTimeout(this.followUpTimer);
      if (s.handsFree === 'follow-up') s.patch({ handsFree: 'on' });
      return;
    }
    if (s.handsFree !== 'on' || !this.voiceTurn) return;
    this.voiceTurn = false;
    this.busyUntil = Date.now();
    s.patch({ handsFree: 'follow-up' });
    clearTimeout(this.followUpTimer);
    this.followUpTimer = setTimeout(() => {
      if (store().handsFree === 'follow-up') store().patch({ handsFree: 'on' });
    }, FOLLOW_UP_MS);
  }

  private beginListening() {
    this.tour.pause();
    this.hush();
    this.voiceTurn = false;
    this.heard = false;
    this.stopRequested = false;
    store().patch({ lastError: null, hint: null, partial: '', listeningSince: Date.now() });
    // With the microphone always open, a chime before every sentence would be tiring.
    if (!store().openMic) playCue('wake');
    activity.begin();
  }

  private handleConnection(connected: boolean) {
    store().patch(connected ? { connected } : { connected, phase: 'idle', partial: '' });
    if (!connected) {
      this.phase = 'idle';
      this.meeting.stop();
      void this.audio.stopAmbient();
      store().patch({ handsFree: 'off', openMic: false, asks: [], screenAsk: null, research: null, meeting: { startedAt: null, text: '' } });
    }
    this.modeChanged();
  }

  private handleMicError(err: Error) {
    const denied = err.name === 'NotAllowedError';
    const missing = err.name === 'NotFoundError';
    this.stopRequested = true;
    void this.audio.interrupt('manual');
    this.fail(
      denied
        ? 'Microphone access is blocked. Allow it from the icon in the address bar, or type instead.'
        : missing
          ? 'No microphone was found. Connect one, or type instead.'
          : `The microphone could not start: ${err.message}`,
    );
  }

  private fail(message: string) {
    store().patch({ lastError: message });
    this.modeChanged();
    playCue('error');
  }

  private setPhase(phase: FridayPhase) {
    const previous = this.phase;
    this.audio.notifyPhase(phase);
    if (phase === previous) return;
    this.phase = phase;
    store().patch({ phase });
    if (phase === 'thinking') activity.thinking();
    if (phase === 'idle') this.voiceTurn = this.heard && !this.stopRequested;
    this.modeChanged();

    if (phase === 'thinking' && previous === 'transcribing') this.thinkingSince = performance.now();
    if (phase === 'interrupted' || phase === 'error') this.browserTts?.cancel();
    if (phase === 'idle') {
      const wasListening = previous === 'listening' || previous === 'transcribing';
      const hint =
        wasListening && !this.heard && !this.stopRequested && !store().lastError && store().handsFree === 'off' && !store().openMic
          ? "I didn't catch anything. Try again a little closer to the microphone."
          : null;
      store().patch({ partial: '', hint });
      this.stopRequested = false;
    }
  }

  private handleEvent(ev: any) {
    const s = store();
    if (ev.turnId) this.turnId = ev.turnId;
    switch (ev.type) {
      case 'server.hello':
        this.serverVoice = ev.voice.tts !== null && this.ttsMode !== 'browser';
        this.announceVoice();
        void this.applyHandsFree();
        s.patch({
          llm: ev.llm,
          voice: { stt: ev.voice.stt, tts: this.serverVoice ? ev.voice.tts : null },
          voiceProblem: null,
          availableTools: ev.tools,
          device: ev.device,
          memoryAvailable: ev.memory,
        });
        break;
      case 'server.skills':
        s.patch({ skills: ev.skills });
        break;
      case 'server.skill':
        s.patch({ skill: ev.active });
        if (!ev.active && s.openMic) void this.keepListening(false);
        break;
      case 'server.said':
        if (this.saying?.id !== ev.id) break;
        // The last sound may still be playing; `modeChanged` ends it then.
        this.saying!.sent = true;
        if (!s.speaking) this.finishSaying();
        break;
      case 'server.place':
        s.patch({ places: { ...s.places, [ev.name]: ev.info } });
        break;
      case 'server.phone':
        s.patch({ phone: ev.phone });
        break;
      case 'server.listening':
        s.patch({ listeningProblem: ev.problem, voice: s.voice && { ...s.voice, stt: ev.stt } });
        break;
      case 'server.permissions':
        s.patch({ permissions: ev.permissions });
        break;
      case 'server.permission.ask':
        if (s.asks.some((a) => a.id === ev.ask.id)) break;
        s.patch({ asks: [...s.asks, ev.ask] });
        playCue('alert');
        this.notify('Friday needs your permission', 'Open Friday to answer. No answer counts as a no.');
        break;
      case 'server.permission.closed':
        s.patch({ asks: s.asks.filter((a) => a.id !== ev.id) });
        break;
      case 'server.upcoming':
        s.patch({ upcoming: ev.items });
        break;
      case 'server.alert':
        this.showAlert(ev.alert);
        break;
      case 'server.research':
        s.patch({ research: ev.text });
        break;
      case 'server.hotword':
        this.audio.nameChecked(ev.id, ev.matched);
        break;
      case 'server.hotword.ready':
        if (ev.error) {
          this.handsFreeFailed();
          this.fail(`Hands-free could not start: ${ev.error}`);
        } else if (s.settings.handsFree) s.patch({ handsFree: 'on' });
        break;
      case 'server.screen.request':
        void this.screenRequested(ev.id);
        break;
      case 'server.meeting':
        this.meetingChanged(ev.startedAt, ev.text);
        break;
      case 'server.memory':
        s.patch({ memoryAvailable: ev.available });
        break;
      case 'server.step':
        activity.server(ev.step);
        break;
      case 'server.system':
        s.pushSystem({
          cpu: ev.cpu,
          memUsed: ev.memUsed,
          memTotal: ev.memTotal,
          uptimeSec: ev.uptimeSec,
        });
        break;
      case 'server.state':
        this.setPhase(ev.state.phase);
        break;
      case 'server.phase':
        this.setPhase(ev.phase);
        break;
      case 'server.transcript':
        if (!ev.segment.text) break;
        this.heard = true;
        if (ev.segment.isFinal) {
          s.appendMessage(ev.turnId, 'user', ev.segment.text, ' ');
          s.patch({ partial: '' });
        } else {
          s.patch({ partial: ev.segment.text });
        }
        activity.heard(store().messages.at(-1)?.turnId === ev.turnId ? [store().messages.at(-1)?.text, store().partial].filter(Boolean).join(' ') : ev.segment.text);
        break;
      case 'server.assistant.delta':
        if (this.thinkingSince > 0) {
          s.patch({ firstWordMs: Math.round(performance.now() - this.thinkingSince) });
          this.thinkingSince = 0;
          // The spoken reply is its own cue; chime only when the voice is off.
          if (!s.settings.voice) playCue('reply');
        }
        s.appendMessage(ev.turnId, 'friday', ev.text);
        activity.writing(ev.text);
        if (this.speaksLocally(ev.turnId)) this.browserTts?.feed(ev.text);
        break;
      case 'server.assistant.message':
        activity.written();
        this.writtenTurn = ev.turnId;
        this.browserTts?.flush();
        break;
      case 'server.tool.update':
        s.upsertTool(ev.tool);
        activity.tool(ev.tool);
        // Say what came before a tool call instead of holding it until the end.
        if (ev.tool.status === 'pending') this.browserTts?.flush();
        break;
      case 'server.tts.frame':
        // Never play both voices: frames are dropped whenever the browser speaks.
        if (!this.serverVoice || !s.settings.voice) break;
        if (ev.turnId === this.stoppedTurn || ev.turnId === this.fallbackTurn) break;
        this.audioTurn = ev.turnId;
        s.patch({ voiceProblem: null });
        this.audio.handlePCMFrameFromServer(ev.pcmBase64);
        break;
      case 'server.tts.failed': {
        s.patch({ voiceProblem: ev.reason });
        this.fallbackTurn = ev.turnId;
        if (this.audioTurn === ev.turnId || !this.speaksLocally(ev.turnId)) break;
        if (this.saying && ev.turnId === `say:${this.saying.id}`) {
          this.sayLocally();
          break;
        }
        if (this.spokenAlert && ev.turnId === `alert:${this.spokenAlert.id}`) {
          this.speakAlert(this.spokenAlert);
          break;
        }
        const written = s.messages.find((m) => m.turnId === ev.turnId && m.role === 'friday');
        if (written) this.browserTts?.feed(written.text);
        if (this.writtenTurn === ev.turnId) this.browserTts?.flush();
        break;
      }
      case 'server.tts.end':
        this.ws.send({ type: 'client.tts.ended', turnId: ev.turnId });
        break;
      case 'server.error':
        this.fail(ev.message);
        break;
      case 'server.pong':
        s.patch({ roundTripMs: Math.max(0, Date.now() - ev.ts) });
        break;
      case 'ui.event':
        this.handleUIEvent(ev.name, ev.payload);
        break;
    }
  }

  private handleUIEvent(name: string, payload: any) {
    const s = store();
    const base = { id: payload.id, createdAt: Date.now() };
    switch (name) {
      case 'ui.show_card':
        s.pushCard({ ...base, kind: 'card', title: payload.title, body: payload.body, tone: payload.tone });
        break;
      case 'ui.show_list':
        s.pushCard({ ...base, kind: 'list', title: payload.title, items: payload.items });
        break;
      case 'ui.show_image':
        s.pushCard({ ...base, kind: 'image', url: payload.url, body: payload.caption });
        break;
      case 'ui.show_draft':
        s.pushCard({ ...base, kind: 'draft', title: payload.title, body: payload.body, to: payload.to, subject: payload.subject });
        break;
      case 'ui.show_report':
        s.pushCard({ ...base, kind: 'report', title: payload.title, body: payload.body, sources: payload.sources });
        break;
      case 'ui.canvas':
        if (payload.canvas?.id !== s.canvas?.id) {
          this.tour.stop();
          forgetMapMoves();
        }
        if (!payload.canvas) {
          s.patch({ canvas: null, canvasWide: false });
          break;
        }
        s.patch({ canvas: payload.canvas });
        s.pushCard({ id: payload.canvas.id, createdAt: Date.now(), kind: 'canvas', title: payload.canvas.title });
        break;
      case 'ui.map':
        this.handleMap(payload);
        break;
      case 'ui.show_file':
        s.patch({ file: payload });
        s.pushCard({ ...base, kind: 'file', title: payload.name, file: payload });
        break;
      case 'ui.sound':
        playAmbience(payload.sound, payload.minutes);
        break;
      case 'ui.clear':
        s.clearCards(payload.id);
        break;
      case 'ui.scene_preset':
        s.patch({ scenePreset: payload.preset });
        break;
    }
  }
}
