import WebSocket from 'ws';
import { getLogger, type CancellationToken } from '@friday/shared';
import type { TTSEvent, TTSListener, TTSSession } from './session.js';

const log = getLogger('tts:sarvam');

const SAMPLE_RATE = 24000;
/** The server drops a connection that is silent for 60 s. */
const PING_MS = 25_000;
/** Longest wait for the next message while audio is still due. */
const STALL_MS = 8000;
/** Wait used once a completion event has come but others are still missing. */
const QUIET_MS = 1500;
/** Silence after the last completion event that means nothing more is coming. */
const SETTLE_MS = 400;
/** Speak at a comma or space rather than let an endless sentence delay the voice. */
const MAX_SENTENCE = 300;

/** Scripts Bulbul v4 Flash can speak; anything else is read as English. */
const SCRIPTS: Array<[RegExp, string]> = [
  [/[\u0900-\u097F]/, 'hi-IN'],
  [/[\u0980-\u09FF]/, 'bn-IN'],
  [/[\u0A00-\u0A7F]/, 'pa-IN'],
  [/[\u0A80-\u0AFF]/, 'gu-IN'],
  [/[\u0B80-\u0BFF]/, 'ta-IN'],
  [/[\u0C00-\u0C7F]/, 'te-IN'],
  [/[\u0C80-\u0CFF]/, 'kn-IN'],
];

export interface SarvamTTSOptions {
  apiKey: string;
  model: string;
  voice: string;
  /** Speaking speed, 0.5 to 2. */
  pace?: number;
  url?: string;
}

/** Streaming text-to-speech over Sarvam's WebSocket, one sentence at a time. */
export class SarvamTTSSession implements TTSSession {
  readonly opensEarly = true;
  readonly pcmSampleRate = SAMPLE_RATE;
  private ws: WebSocket | null = null;
  private listeners = new Set<TTSListener>();
  private buffer = '';
  /** Sentences waiting for the connection to open. */
  private queued: string[] = [];
  private language: string | null = null;
  /** Sentences sent whose completion event has not arrived. */
  private due = 0;
  /** A completion event has arrived since the last sentence was sent. */
  private partlyDone = false;
  private spoke = false;
  private lastMessageAt = 0;
  private closed = false;
  private ping: ReturnType<typeof setInterval> | null = null;
  private oddByte: Buffer | null = null;

  constructor(private readonly opts: SarvamTTSOptions) {
    if (!opts.apiKey) throw new Error('Sarvam API key is required.');
  }

  on(cb: TTSListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async open(token?: CancellationToken): Promise<void> {
    if (this.ws || this.closed) return;
    const query = new URLSearchParams({ model: this.opts.model, send_completion_event: 'true' });
    const base = this.opts.url ?? 'wss://api.sarvam.ai/text-to-speech/ws';
    const ws = new WebSocket(`${base}?${query}`, {
      headers: { 'Api-Subscription-Key': this.opts.apiKey },
      perMessageDeflate: false,
    });
    this.ws = ws;
    ws.on('message', (raw) => this.handleMessage(raw.toString()));

    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.on('error', (err) => {
        reject(err);
        this.fail(err.message);
      });
      ws.on('close', (code, reason) => {
        reject(new Error('Sarvam closed the connection.'));
        if (this.closed) return;
        this.fail(`connection closed (${code}) ${reason.toString()}`.trim());
      });
      token?.onCancel(() => this.interrupt());
    });

    this.ping = setInterval(() => this.transmit({ type: 'ping' }), PING_MS);
    const waiting = this.queued;
    this.queued = [];
    for (const sentence of waiting) this.speak(sentence);
    this.emit({ type: 'open' });
  }

  feedSentenceAware(text: string): void {
    this.buffer += text;
    for (;;) {
      const end = /[.!?।\n](?=\s)|\n/.exec(this.buffer);
      let cut = end ? end.index + 1 : -1;
      if (cut < 0 && this.buffer.length > MAX_SENTENCE) {
        cut = Math.max(this.buffer.lastIndexOf(', ') + 1, 0) || this.buffer.lastIndexOf(' ');
        if (cut <= 0) cut = MAX_SENTENCE;
      }
      if (cut < 0) return;
      const sentence = this.buffer.slice(0, cut);
      this.buffer = this.buffer.slice(cut);
      this.speak(sentence);
    }
  }

  flush(): void {
    const rest = this.buffer;
    this.buffer = '';
    this.speak(rest);
  }

  async finish(): Promise<void> {
    this.flush();
    const startedAt = Date.now();
    while (!this.closed && (this.spoke || this.queued.length > 0)) {
      const waiting = this.due > 0 || this.queued.length > 0;
      const limit = !waiting ? SETTLE_MS : this.partlyDone ? QUIET_MS : STALL_MS;
      if (Date.now() - Math.max(this.lastMessageAt, waiting ? startedAt : 0) > limit) {
        if (limit === STALL_MS) log.warn({ due: this.due }, 'sarvam stopped sending audio');
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    this.interrupt();
  }

  interrupt(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.ping) clearInterval(this.ping);
    this.queued = [];
    this.buffer = '';
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.close(1000);
    else this.ws?.terminate();
  }

  private speak(text: string): void {
    const sentence = text.replace(/[*_#`]/g, '').trim();
    if (!/[\p{L}\p{N}]/u.test(sentence) || this.closed) return;
    if (this.ws?.readyState !== WebSocket.OPEN) {
      this.queued.push(sentence);
      return;
    }
    const language = SCRIPTS.find(([script]) => script.test(sentence))?.[1] ?? 'en-IN';
    if (language !== this.language) {
      this.language = language;
      this.transmit({
        type: 'config',
        data: {
          language_code: language,
          speaker: this.opts.voice,
          pace: this.opts.pace ?? 1,
          output_audio_codec: 'linear16',
          speech_sample_rate: SAMPLE_RATE,
          // Each sentence is flushed explicitly, so the server should not start early.
          min_buffer_size: 200,
          enable_preprocessing: true,
        },
      });
    }
    this.due++;
    this.spoke = true;
    this.partlyDone = false;
    this.lastMessageAt = Date.now();
    this.transmit({ type: 'text', data: { text: sentence } });
    this.transmit({ type: 'flush' });
  }

  private transmit(message: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private handleMessage(raw: string): void {
    if (this.closed) return;
    this.lastMessageAt = Date.now();
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === 'audio' && msg.data?.audio) {
      const pcm = this.toSamples(Buffer.from(msg.data.audio, 'base64'));
      if (pcm.length > 0) this.emit({ type: 'audio', pcm, isFinal: false });
    } else if (msg.type === 'event' && msg.data?.event_type === 'final') {
      this.due = Math.max(0, this.due - 1);
      this.partlyDone = true;
      if (this.due === 0) this.emit({ type: 'final' });
    } else if (msg.type === 'error') {
      this.fail(`${msg.data?.message ?? 'unknown error'} (${msg.data?.code ?? '?'})`);
    }
  }

  /** Chunks can end in the middle of a 16-bit sample; the half is kept for the next one. */
  private toSamples(chunk: Buffer): Int16Array {
    const bytes = this.oddByte ? Buffer.concat([this.oddByte, chunk]) : chunk;
    const even = bytes.length - (bytes.length % 2);
    this.oddByte = even < bytes.length ? Buffer.from(bytes.subarray(even)) : null;
    const samples = new Int16Array(even / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(i * 2);
    return samples;
  }

  private fail(message: string): void {
    if (this.closed) return;
    this.interrupt();
    const rejected = /\b(401|403)\b/.test(message);
    this.emit({
      type: 'error',
      error: new Error(
        rejected
          ? 'Sarvam rejected the API key. Check SARVAM_API_KEY in .env.'
          : `Sarvam text-to-speech: ${message}`,
      ),
    });
  }

  private emit(ev: TTSEvent): void {
    for (const cb of [...this.listeners]) cb(ev);
  }
}
