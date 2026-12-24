import WebSocket from 'ws';
import { getLogger, type CancellationToken } from '@friday/shared';
import type { STTEvent, STTListener, STTSession } from './session.js';

const log = getLogger('stt:sarvam');

const FINISH_TIMEOUT_MS = 1500;
/** The server only reports a turn's end after hearing speech, so silence needs its own limit. */
const NO_SPEECH_MS = 10_000;
/** 5 s of 20 ms frames: more than any connection should take to open. */
const MAX_QUEUED_FRAMES = 250;

export interface SarvamSTTOptions {
  apiKey: string;
  model: string;
  /** e.g. `en-IN`, `hi-IN`, or `auto` to detect it. */
  language: string;
  /** Pause that ends the turn. */
  silenceMs?: number;
  noSpeechMs?: number;
  url?: string;
}

/** Realtime speech-to-text over Sarvam's WebSocket. */
export class SarvamSTTSession implements STTSession {
  private ws: WebSocket | null = null;
  private listeners = new Set<STTListener>();
  private queued: Int16Array[] = [];
  private closed = false;
  private finishing = false;
  private opening: Promise<void> | null = null;
  private noSpeechTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: SarvamSTTOptions) {
    if (!opts.apiKey) throw new Error('Sarvam API key is required.');
  }

  on(cb: STTListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  open(token?: CancellationToken): Promise<void> {
    this.opening ??= this.connect(token);
    return this.opening;
  }

  private async connect(token?: CancellationToken): Promise<void> {
    if (this.closed) return;
    const query = new URLSearchParams({
      model: this.opts.model,
      language_code: this.opts.language,
      // Hindi in Devanagari and English in Latin letters, also within one sentence.
      ...(this.opts.language !== 'en-IN' && { mode: 'codemix' }),
      stream_type: 'fast',
      sample_rate: '16000',
      encoding: 'linear16',
      silence_duration_ms: String(this.opts.silenceMs ?? 800),
    });
    const base = this.opts.url ?? 'wss://api.sarvam.ai/speech-to-text-realtime/ws';
    const ws = new WebSocket(`${base}?${query}`, {
      headers: { 'Api-Subscription-Key': this.opts.apiKey },
      perMessageDeflate: false,
    });
    this.ws = ws;
    ws.on('message', (raw) => this.handleMessage(raw.toString()));
    ws.on('close', (code, reason) => {
      this.clearTimer();
      if (!this.closed && !this.finishing) {
        const error = new Error(sarvamProblem(`connection closed (${code}) ${reason}`.trim()));
        this.emit({ type: 'error', error });
      }
      this.emit({ type: 'close', code, reason: reason.toString() });
    });

    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.on('error', (err) => {
        const error = new Error(sarvamProblem(err.message));
        reject(error);
        if (!this.closed) this.emit({ type: 'error', error });
      });
      ws.once('close', () => reject(new Error('Sarvam closed the connection.')));
      token?.onCancel(() => void this.close());
    });

    for (const frame of this.queued) this.transmit(frame);
    this.queued = [];
    this.noSpeechTimer = setTimeout(
      () => this.emit({ type: 'utterance_end', lastWordEndMs: 0 }),
      this.opts.noSpeechMs ?? NO_SPEECH_MS,
    );
    this.emit({ type: 'open' });
  }

  send(frame: Int16Array): void {
    if (this.closed) return;
    if (this.ws?.readyState === WebSocket.OPEN) this.transmit(frame);
    else if (this.queued.length < MAX_QUEUED_FRAMES) this.queued.push(frame);
  }

  async finish(): Promise<void> {
    await this.opening?.catch(() => {});
    const ws = this.ws;
    if (!ws || this.closed || ws.readyState !== WebSocket.OPEN) return;
    this.finishing = true;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, FINISH_TIMEOUT_MS);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.once('close', done);
      ws.on('message', (raw) => {
        if (raw.toString().includes('"session.end"')) done();
      });
      ws.send(JSON.stringify({ event: 'end' }));
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.clearTimer();
    this.queued = [];
    // terminate() also works while the socket is still connecting.
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.close(1000);
    else this.ws?.terminate();
  }

  private transmit(frame: Int16Array): void {
    this.ws?.send(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
  }

  private handleMessage(raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    switch (msg.event) {
      case 'vad.speech_start':
        this.clearTimer();
        this.emit({ type: 'speech_started' });
        break;
      case 'transcript.partial':
      case 'transcript.final': {
        const text = String(msg.text ?? '').trim();
        if (!text) break;
        this.clearTimer();
        const isFinal = msg.event === 'transcript.final';
        this.emit({
          type: 'transcript',
          segment: { text, isFinal, confidence: 1, startMs: 0, endMs: 0 },
        });
        if (isFinal) this.emit({ type: 'utterance_end', lastWordEndMs: 0 });
        break;
      }
      case 'error': {
        const error = new Error(sarvamProblem(String(msg.message ?? msg.code), msg.code));
        if (msg.is_fatal) this.emit({ type: 'error', error });
        else log.warn({ err: error }, 'sarvam stt warning');
        break;
      }
    }
  }

  private clearTimer(): void {
    if (this.noSpeechTimer) clearTimeout(this.noSpeechTimer);
    this.noSpeechTimer = null;
  }

  private emit(ev: STTEvent): void {
    for (const cb of [...this.listeners]) cb(ev);
  }
}

function sarvamProblem(message: string, code = ''): string {
  if (/\b(401|403)\b/.test(message) || code === 'invalid_subscription_key') {
    return 'Sarvam rejected the API key. Check SARVAM_API_KEY in .env.';
  }
  if (/\b(402|429)\b/.test(message) || /quota|rate/.test(code)) {
    return `Sarvam's credit or rate limit was reached (${message}).`;
  }
  return `Sarvam speech-to-text: ${message}`;
}
