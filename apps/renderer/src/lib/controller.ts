import type { FridayPhase } from '@friday/shared';
import { deriveMode, useFridayStore } from './state-store';
import { WSClient } from './ws-client';
import { AudioBridge } from './audio-bridge';
import { BrowserTTS } from './browser-tts';
import { markWord, signals } from './signals';
import { playCue } from './sounds';

export type TTSMode = 'browser' | 'server';

export interface ControllerOptions {
  orchestratorUrl: string;
  accessKey: string;
  keyword?: string;
  /** "browser" = free Web Speech API; "server" = play tts.frame audio from orchestrator. */
  ttsMode?: TTSMode;
  /** Optional preferred OS voice URI for browser TTS. */
  ttsVoiceURI?: string;
}

const store = () => useFridayStore.getState();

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

  constructor(opts: ControllerOptions) {
    const ttsMode = opts.ttsMode ?? 'browser';

    this.ws = new WSClient({
      url: opts.orchestratorUrl,
      onEvent: (ev) => this.handleEvent(ev),
      onConnectionChange: (connected) => this.handleConnection(connected),
    });
    this.audio = new AudioBridge({
      accessKey: opts.accessKey,
      keyword: opts.keyword,
      ws: this.ws,
      onWake: () => this.beginListening(),
      onMicError: (err) => this.handleMicError(err),
    });

    if (ttsMode === 'browser' && BrowserTTS.isSupported()) {
      this.browserTts = new BrowserTTS({
        voiceURI: opts.ttsVoiceURI,
        onWord: markWord,
        onSpeakingChange: (speaking) => {
          signals.speaking = speaking;
          store().patch({ speaking });
        },
      });
    } else {
      this.browserTts = null;
      if (ttsMode === 'browser') {
        console.warn('[controller] browser TTS unsupported; falling back to server frames');
      }
    }
  }

  async start() {
    this.ws.start();
    await this.audio.start();
  }

  async stop() {
    this.browserTts?.cancel();
    await this.audio.stop();
    this.ws.stop();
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
    this.browserTts?.cancel();
    playCue('stop');
    void this.audio.interrupt('manual');
  }

  reset() {
    this.stopRequested = true;
    this.browserTts?.cancel();
    this.ws.send({ type: 'client.reset' });
    store().reset();
  }

  sendText(text: string): boolean {
    if (!text.trim() || !store().connected) return false;
    this.browserTts?.cancel();
    store().patch({ lastError: null, hint: null });
    playCue('sent');
    this.ws.send({ type: 'client.text', text: text.trim() });
    return true;
  }

  toggleVoice() {
    store().toggle('voice');
    if (!store().settings.voice) {
      this.browserTts?.cancel();
      this.audio.silence();
    }
  }

  private beginListening() {
    this.browserTts?.cancel();
    this.heard = false;
    this.stopRequested = false;
    store().patch({ lastError: null, hint: null, partial: '', listeningSince: Date.now() });
    playCue('wake');
  }

  private handleConnection(connected: boolean) {
    store().patch(connected ? { connected } : { connected, phase: 'idle', partial: '' });
    if (!connected) this.phase = 'idle';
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
    playCue('error');
  }

  private setPhase(phase: FridayPhase) {
    const previous = this.phase;
    this.audio.notifyPhase(phase);
    if (phase === previous) return;
    this.phase = phase;
    store().patch({ phase });

    if (phase === 'thinking' && previous === 'transcribing') this.thinkingSince = performance.now();
    if (phase === 'interrupted' || phase === 'error') this.browserTts?.cancel();
    if (phase === 'idle') {
      const wasListening = previous === 'listening' || previous === 'transcribing';
      const hint =
        wasListening && !this.heard && !this.stopRequested
          ? "I didn't catch anything. Try again a little closer to the microphone."
          : null;
      store().patch({ partial: '', hint });
      this.stopRequested = false;
    }
  }

  private handleEvent(ev: any) {
    const s = store();
    switch (ev.type) {
      case 'server.hello':
        s.patch({ llm: ev.llm });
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
        break;
      case 'server.assistant.delta':
        if (this.thinkingSince > 0) {
          s.patch({ firstWordMs: Math.round(performance.now() - this.thinkingSince) });
          this.thinkingSince = 0;
          // The spoken reply is its own cue; chime only when the voice is off.
          if (!s.settings.voice) playCue('reply');
        }
        s.appendMessage(ev.turnId, 'friday', ev.text);
        if (s.settings.voice) this.browserTts?.feed(ev.text);
        break;
      case 'server.assistant.message':
        this.browserTts?.flush();
        break;
      case 'server.tool.update':
        s.upsertTool(ev.tool);
        // Say what came before a tool call instead of holding it until the end.
        if (ev.tool.status === 'pending') this.browserTts?.flush();
        break;
      case 'server.tts.frame':
        // Server-rendered audio. Ignore when we're driving TTS in the browser.
        if (!this.browserTts && s.settings.voice) this.audio.handlePCMFrameFromServer(ev.pcmBase64);
        break;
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
      case 'ui.clear':
        s.clearCards(payload.id);
        break;
      case 'ui.scene_preset':
        s.patch({ scenePreset: payload.preset });
        break;
    }
  }
}
