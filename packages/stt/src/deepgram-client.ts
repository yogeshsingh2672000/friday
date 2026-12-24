import { createClient, LiveTranscriptionEvents, type ListenLiveClient } from '@deepgram/sdk';
import { getLogger, type CancellationToken, type TranscriptSegment } from '@friday/shared';
import type { STTEvent, STTListener, STTSession } from './session.js';

const log = getLogger('stt:deepgram');

export interface DeepgramStreamOptions {
  apiKey: string;
  model?: string;
  language?: string;
  sampleRate?: number;
  channels?: number;
  /** Endpointing (silence ms) before utterance finalisation. */
  endpointingMs?: number;
  /** Detect partial utterances during long pauses. */
  utteranceEndMs?: number;
  smartFormat?: boolean;
  interimResults?: boolean;
  punctuate?: boolean;
  vadEvents?: boolean;
}

/** 30 s of 20 ms frames. */
const MAX_WAITING = 1500;

/**
 * Deepgram streaming STT session. Holds an open live connection, accepts
 * Int16 PCM frames at `sampleRate`, and emits typed events. The session is
 * single-use: call `close()` and create a new instance for the next turn,
 * or hold one open across turns (Deepgram bills only for actual audio sent).
 */
export class DeepgramSession implements STTSession {
  private readonly client: ReturnType<typeof createClient>;
  private live: ListenLiveClient | null = null;
  private listeners = new Set<STTListener>();
  private keepAlive: ReturnType<typeof setInterval> | null = null;
  private opened = false;
  /** Sound from before the connection opened, which the SDK would lose. */
  private waiting: Int16Array[] | null = [];
  private closed = false;

  constructor(private readonly opts: DeepgramStreamOptions) {
    if (!opts.apiKey) throw new Error('Deepgram API key is required.');
    this.client = createClient(opts.apiKey);
  }

  on(cb: STTListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async open(token?: CancellationToken): Promise<void> {
    if (this.opened) return;
    this.opened = true;

    const sampleRate = this.opts.sampleRate ?? 16000;
    const channels = this.opts.channels ?? 1;
    this.live = this.client.listen.live({
      model: this.opts.model ?? 'nova-2',
      language: this.opts.language ?? 'en-US',
      smart_format: this.opts.smartFormat ?? true,
      interim_results: this.opts.interimResults ?? true,
      punctuate: this.opts.punctuate ?? true,
      vad_events: this.opts.vadEvents ?? true,
      endpointing: this.opts.endpointingMs ?? 250,
      utterance_end_ms: this.opts.utteranceEndMs ?? 1000,
      encoding: 'linear16',
      sample_rate: sampleRate,
      channels,
    });

    const live = this.live!;

    await new Promise<void>((resolve, reject) => {
      const onOpen = () => {
        log.info({ model: this.opts.model }, 'deepgram open');
        const waiting = this.waiting ?? [];
        this.waiting = null;
        for (const frame of waiting) this.send(frame);
        this.emit({ type: 'open' });
        // keep-alive every 5s so idle connections don't get reaped
        this.keepAlive = setInterval(() => {
          try {
            live.keepAlive();
          } catch (err) {
            log.warn({ err }, 'keepAlive failed');
          }
        }, 5000);
        resolve();
      };
      const onError = (err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        log.error({ err: error }, 'deepgram connection error');
        this.emit({ type: 'error', error });
        reject(error);
      };
      live.once(LiveTranscriptionEvents.Open, onOpen);
      live.once(LiveTranscriptionEvents.Error, onError);
      token?.onCancel(() => {
        try {
          live.requestClose();
        } catch {}
      });
    });

    live.on(LiveTranscriptionEvents.Transcript, (msg: any) => {
      try {
        const alt = msg?.channel?.alternatives?.[0];
        if (!alt) return;
        const segment: TranscriptSegment = {
          text: alt.transcript ?? '',
          isFinal: Boolean(msg.is_final),
          confidence: Number(alt.confidence ?? 0),
          startMs: Math.round((msg.start ?? 0) * 1000),
          endMs: Math.round(((msg.start ?? 0) + (msg.duration ?? 0)) * 1000),
        };
        if (segment.text.length === 0 && !segment.isFinal) return;
        this.emit({ type: 'transcript', segment });
      } catch (err) {
        log.warn({ err }, 'failed to parse transcript');
      }
    });

    live.on(LiveTranscriptionEvents.UtteranceEnd, (msg: any) => {
      this.emit({ type: 'utterance_end', lastWordEndMs: Math.round((msg?.last_word_end ?? 0) * 1000) });
    });

    live.on(LiveTranscriptionEvents.SpeechStarted, () => {
      this.emit({ type: 'speech_started' });
    });

    live.on(LiveTranscriptionEvents.Metadata, (data: unknown) => {
      this.emit({ type: 'metadata', data });
    });

    live.on(LiveTranscriptionEvents.Close, (ev: any) => {
      this.cleanup();
      this.emit({ type: 'close', code: ev?.code, reason: ev?.reason });
    });

    live.on(LiveTranscriptionEvents.Error, (err: unknown) => {
      const error = err instanceof Error ? err : new Error(String(err));
      this.emit({ type: 'error', error });
    });
  }

  /** Push an Int16 PCM frame to Deepgram. Frames sent before `open()` resolves are kept. */
  send(frame: Int16Array): void {
    if (this.closed) return;
    if (this.waiting) {
      if (this.waiting.length < MAX_WAITING) this.waiting.push(frame);
      return;
    }
    if (!this.live) return;
    try {
      const buf = Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength);
      this.live.send(buf);
    } catch (err) {
      log.warn({ err }, 'send failed');
    }
  }

  /**
   * Tell Deepgram we're done sending audio for this utterance and to finalise
   * any pending interim transcript. Resolves once the last transcript has been
   * delivered (Deepgram then closes the stream), or after `timeoutMs`.
   */
  async finish(timeoutMs = 1000): Promise<void> {
    const live = this.live;
    if (!live || this.closed) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      live.once(LiveTranscriptionEvents.Close, done);
      try {
        live.finish();
      } catch (err) {
        log.warn({ err }, 'finish failed');
        done();
      }
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.waiting = null;
    this.cleanup();
    try {
      this.live?.requestClose();
    } catch {}
    this.live = null;
  }

  private cleanup() {
    if (this.keepAlive) {
      clearInterval(this.keepAlive);
      this.keepAlive = null;
    }
  }

  private emit(ev: STTEvent) {
    for (const cb of [...this.listeners]) {
      try {
        cb(ev);
      } catch (err) {
        log.error({ err }, 'listener threw');
      }
    }
  }
}
