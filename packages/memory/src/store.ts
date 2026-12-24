import type { MemoryRecord } from '@friday/shared';

export interface SaveInput {
  sessionId: string;
  text: string;
  metadata?: Record<string, unknown>;
}

export interface SearchOptions {
  sessionId?: string;
  limit?: number;
  /** Cosine distance threshold (0..2). Lower = stricter. */
  threshold?: number;
}

export interface SearchHit extends MemoryRecord {
  score: number;
}

export interface MemoryStore {
  save(input: SaveInput): Promise<MemoryRecord>;
  search(text: string, opts?: SearchOptions): Promise<SearchHit[]>;
  /** Newest first. */
  list(limit?: number): Promise<MemoryRecord[]>;
  delete(id: string): Promise<boolean>;
}

/** Runs `check` before every operation, so nothing is read when it throws. */
export function guardStore(store: MemoryStore, check: () => void): MemoryStore {
  return {
    save: async (input) => (check(), store.save(input)),
    search: async (text, opts) => (check(), store.search(text, opts)),
    list: async (limit) => (check(), store.list(limit)),
    delete: async (id) => (check(), store.delete(id)),
  };
}
