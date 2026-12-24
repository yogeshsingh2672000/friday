import type { CancellationToken } from '@friday/shared';

export type TTSEvent =
  | { type: 'open' }
  | { type: 'audio'; pcm: Int16Array; isFinal: boolean }
  | { type: 'alignment'; chars: string[]; startMs: number[]; durationMs: number[] }
  | { type: 'final' }
  | { type: 'error'; error: Error }
  | { type: 'close'; code: number; reason: string };

export type TTSListener = (ev: TTSEvent) => void;

/** One spoken reply: text goes in as it is written, PCM audio comes out. Single-use. */
export interface TTSSession {
  /**
   * True when text fed before the connection is open is kept, and the
   * connection may sit idle. Such a session is opened while the user is still
   * talking, so connecting adds no delay to the reply.
   */
  readonly opensEarly: boolean;
  readonly pcmSampleRate: number;
  on(cb: TTSListener): () => void;
  open(token?: CancellationToken): Promise<void>;
  feedSentenceAware(text: string): void;
  /** Speak what has been fed so far without waiting for the sentence to end. */
  flush(): void;
  /** No more text: resolves once all audio has been delivered. */
  finish(): Promise<void>;
  /** Stop at once. Idempotent. */
  interrupt(): void;
}
