import type { CancellationToken, TranscriptSegment } from '@friday/shared';

export type STTEvent =
  | { type: 'open' }
  | { type: 'transcript'; segment: TranscriptSegment }
  | { type: 'utterance_end'; lastWordEndMs: number }
  | { type: 'speech_started' }
  | { type: 'metadata'; data: unknown }
  | { type: 'close'; code?: number; reason?: string }
  | { type: 'error'; error: Error };

export type STTListener = (ev: STTEvent) => void;

/** One spoken turn: 16 kHz mono PCM goes in, transcripts come out. Single-use. */
export interface STTSession {
  on(cb: STTListener): () => void;
  open(token?: CancellationToken): Promise<void>;
  send(frame: Int16Array): void;
  /** No more audio: resolves once the last transcript has been delivered. */
  finish(): Promise<void>;
  close(): Promise<void>;
}
