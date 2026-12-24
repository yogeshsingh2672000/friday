import {
  WakeWord,
  Microphone,
  PCMPlayback,
  EnergyVAD,
  base64ToInt16,
  int16ToBase64,
  rmsLevel,
  type VADConfig,
} from '@friday/audio/browser';
import type { WSClient } from './ws-client';
import { clearMic, pushMicFrame, signals } from './signals';
import { InterruptionDetector } from './interruption';
import type { Mode } from './state-store';

/** Tuned to notice normal speech across a desk while Friday is waiting. */
const AMBIENT: VADConfig = { speechThreshold: 0.014, triggerFrames: 4, silenceFrames: 30 };
/** Sound kept from before speech was noticed, so the first syllable survives. */
const PRE_ROLL = 25;
/** 1.5 s: enough to hear "Hey Friday". */
const NAME_FRAMES = 75;
/** 10 s, a limit on what waits for the check to answer. */
const MAX_WAITING_FRAMES = 500;

export interface AudioBridgeOptions {
  accessKey: string;
  keyword?: string;
  ws: WSClient;
  /** A turn is starting, from the wake word or a button. */
  onWake?: () => void;
  onMicError?: (err: Error) => void;
  /** While waiting: ignore sound, listen for the name, take anything said, or notice being interrupted. */
  listenFor?: () => 'nothing' | 'name' | 'anything' | 'interruption';
  /** Whether Friday can be heard right now. */
  isAudible?: () => boolean;
  /** Pause or continue the browser's voice. */
  hold?: (on: boolean) => void;
  /** Server speech started or stopped being audible. */
  onPlayback?: (playing: boolean) => void;
}

/**
 * Wires browser audio I/O to the orchestrator WS:
 *   - Wake word always listening (Porcupine) — OPTIONAL; disabled when no
 *     Picovoice access key is configured. Without it, turns are triggered
 *     manually (Space key or on-screen Wake button).
 *   - After wake, mic capture streams 16kHz PCM frames -> client.audio.frame.
 *   - After that the mic stays open until Friday is done, only on this computer,
 *     to notice the user talking over Friday (`InterruptionDetector`).
 *   - TTS PCM frames arriving via WS -> PCMPlayback (scheduled gapless playback).
 */
export class AudioBridge {
  private wake: WakeWord | null = null;
  private mic: Microphone | null = null;
  private playback: PCMPlayback | null = null;
  private interruption = new InterruptionDetector({
    isAudible: () => this.opts.isAudible?.() ?? false,
    hold: (on) => {
      this.playback?.hold(on);
      this.opts.hold?.(on);
    },
  });
  /** The question was asked; from here on the mic is only for interrupting. */
  private asked = false;
  private capturing = false;
  private seq = 0;
  /** True from wake until the server is listening; see `notifyPhase`. */
  private awaitingTurn = false;

  private ambient: Microphone | null = null;
  private ambientVad = new EnergyVAD(AMBIENT);
  private recent: Int16Array[] = [];
  /** What is being said right now, while it is unclear whether it is for Friday. */
  private heardNow: { id: number; frames: Int16Array[]; asked: boolean } | null = null;
  private heardId = 0;
  private ignoring = false;

  constructor(private readonly opts: AudioBridgeOptions) {
    if (opts.accessKey && opts.accessKey.trim().length > 0) {
      this.wake = new WakeWord({
        accessKey: opts.accessKey,
        keyword: opts.keyword ?? 'jarvis',
        onWake: ({ keyword }) => this.handleWake(keyword),
        onError: (err) => console.error('[audio:wake]', err),
      });
    } else {
      console.info('[audio] wake word disabled (no Picovoice key). Use Space / Wake button to start a turn.');
    }
  }

  get hasWakeWord(): boolean {
    return this.wake !== null;
  }

  async start() {
    if (this.wake) {
      try {
        await this.wake.start();
      } catch (err) {
        console.error('[audio:wake] start failed; falling back to manual trigger only', err);
        this.wake = null;
      }
    }
    this.playback = new PCMPlayback({
      sampleRate: 24000,
      onLevel: (level) => (signals.playbackLevel = level),
      onEnded: () => this.opts.onPlayback?.(false),
    });
    await this.playback.start();
  }

  /** Keep the microphone open and wait for the name. */
  async startAmbient(): Promise<void> {
    if (this.ambient) return;
    const mic = new Microphone({
      onFrame: (frame) => this.handleAmbientFrame(frame),
      onError: (err) => console.error('[audio:ambient]', err),
    });
    this.ambient = mic;
    try {
      await mic.start();
    } catch (err) {
      if (this.ambient === mic) this.ambient = null;
      throw err;
    }
    if (this.ambient !== mic) await mic.stop();
  }

  async stopAmbient(): Promise<void> {
    const mic = this.ambient;
    this.ambient = null;
    this.forgetAmbient();
    await mic?.stop();
  }

  /** The server's answer to whether a piece of speech began with the name. */
  nameChecked(id: number, matched: boolean): void {
    const said = this.heardNow;
    if (!said || said.id !== id) return;
    this.heardNow = null;
    if (matched) this.beginWith(said.frames);
    else this.ignoring = true;
  }

  private forgetAmbient(): void {
    this.heardNow = null;
    this.recent = [];
    this.ignoring = false;
    this.ambientVad.reset();
  }

  private handleAmbientFrame(frame: Int16Array): void {
    // One open microphone serves both waiting and talking.
    if (this.capturing && !this.asked) {
      if (!this.mic) this.handleMicFrame(frame);
      return;
    }
    const wanted = this.opts.listenFor?.() ?? 'nothing';
    if (wanted === 'interruption') {
      this.forgetAmbient();
      if (!this.mic) this.watch(frame);
      return;
    }
    if (wanted === 'nothing') {
      this.forgetAmbient();
      return;
    }
    const { speaking } = this.ambientVad.process(frame);
    if (this.ignoring) {
      if (speaking) return;
      this.ignoring = false;
    }
    const said = this.heardNow;
    if (!said) {
      this.recent.push(frame);
      if (this.recent.length > PRE_ROLL) this.recent.shift();
      if (!speaking) return;
      const frames = this.recent;
      this.recent = [];
      if (wanted === 'anything') this.beginWith(frames);
      else this.heardNow = { id: ++this.heardId, frames, asked: false };
      return;
    }
    said.frames.push(frame);
    if (!said.asked && (said.frames.length >= NAME_FRAMES || !speaking)) {
      said.asked = true;
      this.opts.ws.send({ type: 'client.hotword', id: said.id, pcmBase64: int16ToBase64(join(said.frames)) });
    }
    if (said.frames.length > MAX_WAITING_FRAMES) this.heardNow = null;
  }

  /** Start a turn with sound that was already recorded. */
  private beginWith(frames: Int16Array[]): void {
    void this.handleWake('friday');
    for (const frame of frames) this.handleMicFrame(frame);
  }

  async stop() {
    await this.stopAmbient();
    await this.stopCapture();
    if (this.wake) {
      try {
        await this.wake.stop();
      } catch {}
    }
    try {
      await this.playback?.stop();
    } catch {}
    this.playback = null;
  }

  /** Manually start a turn (e.g. from the on-screen button) without wake. */
  async manualStart() {
    this.handleWake('manual');
  }

  /** Hard interrupt — used when the user clicks "stop" or speaks over Friday. */
  async interrupt(reason: 'user_voice' | 'manual' | 'wake') {
    this.awaitingTurn = false;
    this.opts.ws.send({ type: 'client.interrupt', reason });
    this.silence();
    await this.stopCapture();
  }

  /** Finish the utterance now; the server answers what it has heard. */
  async finish() {
    this.awaitingTurn = false;
    if (!this.capturing) return;
    this.opts.ws.send({ type: 'client.audio.end' });
    this.askedNow();
  }

  private askedNow(): void {
    if (this.asked) return;
    this.asked = true;
    this.interruption.reset();
    clearMic();
  }

  /** Follows what the user sees, which outlasts the server's turn while Friday speaks. */
  modeIs(mode: Mode): void {
    if (this.awaitingTurn) return;
    if (mode === 'thinking' || mode === 'working' || mode === 'speaking') this.askedNow();
    else if (mode !== 'listening') void this.stopCapture();
  }

  private watch(frame: Int16Array): void {
    const said = this.interruption.process(frame, rmsLevel(frame));
    if (said) this.beginWith(said);
  }

  /** Drop any audio still queued for playback. */
  silence() {
    this.interruption.reset();
    this.playback?.interrupt();
    this.opts.onPlayback?.(false);
  }

  handlePCMFrameFromServer(b64: string) {
    if (!this.playback) return;
    const pcm = base64ToInt16(b64);
    this.playback.enqueue(pcm);
    this.opts.onPlayback?.(true);
  }

  // ------------------------------------------------------------------

  private async handleWake(keyword: string) {
    // First, so that silencing Friday does not also close the microphone.
    this.awaitingTurn = true;
    this.opts.onWake?.();
    // Tell server we woke; server begins a turn.
    this.opts.ws.send({ type: 'client.wake', confidence: 1.0, keyword });
    // If the assistant was speaking, interrupt locally too.
    this.silence();
    await this.startCapture();
  }

  private async startCapture() {
    this.asked = false;
    if (this.capturing) return;
    this.capturing = true;
    this.seq = 0;
    if (this.ambient?.isRunning) {
      this.forgetAmbient();
      this.opts.ws.send({ type: 'client.audio.start', sampleRate: 16000, channels: 1 });
      return;
    }

    const mic = new Microphone({
      targetSampleRate: 16000,
      frameSamples: 320,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      onFrame: (frame) => this.handleMicFrame(frame),
      onError: (err) => this.opts.onMicError?.(err),
    });
    this.mic = mic;
    try {
      await mic.start();
      // Stopped while the browser was still opening the microphone: release it,
      // or it would stay on with nothing left to turn it off.
      if (this.mic !== mic) {
        await mic.stop();
        return;
      }
      this.opts.ws.send({ type: 'client.audio.start', sampleRate: 16000, channels: 1 });
    } catch (err) {
      if (this.mic !== mic) return;
      console.error('[audio:mic] start failed', err);
      this.capturing = false;
      this.mic = null;
      this.opts.onMicError?.(err as Error);
    }
  }

  private handleMicFrame(frame: Int16Array) {
    if (!this.capturing) return;
    if (this.asked) {
      this.watch(frame);
      return;
    }
    const level = rmsLevel(frame);
    pushMicFrame(frame, level);

    this.opts.ws.send({
      type: 'client.audio.frame',
      pcmBase64: int16ToBase64(frame),
      seq: this.seq++,
      level,
    });
  }

  private async stopCapture() {
    if (!this.capturing) return;
    // Settle everything before waiting, so a new turn can start meanwhile.
    this.capturing = false;
    this.asked = false;
    const mic = this.mic;
    this.mic = null;
    clearMic();
    this.opts.ws.send({ type: 'client.audio.end' });
    try {
      await mic?.stop();
    } catch {}
  }

  /** The server is listening, or could not. */
  notifyPhase(phase: string) {
    if (phase === 'listening' || phase === 'error') this.awaitingTurn = false;
    if (phase === 'error') void this.stopCapture();
  }
}

function join(frames: Int16Array[]): Int16Array {
  const out = new Int16Array(frames.reduce((n, f) => n + f.length, 0));
  let at = 0;
  for (const f of frames) {
    out.set(f, at);
    at += f.length;
  }
  return out;
}
