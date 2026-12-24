import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { nanoid } from 'nanoid';
import { getLogger, type MemoryRecord } from '@friday/shared';
import type { MemoryStore, SaveInput, SearchHit, SearchOptions } from './store.js';

const log = getLogger('memory:local');
const MODEL = 'Xenova/multilingual-e5-small';
/** This model scores unrelated texts up to about 0.75, so its useful range is narrow. */
const UNRELATED = 0.74;

type Embed = (texts: string[]) => Promise<number[][]>;
interface Saved extends MemoryRecord {
  vector?: number[];
}

/** Turns text into vectors on this computer. The model is downloaded once. */
export function createLocalEmbedder(modelDir: string): Embed {
  let loading: Promise<(texts: string[]) => Promise<number[][]>> | null = null;
  const load = async () => {
    const { env, pipeline } = await import('@huggingface/transformers');
    env.cacheDir = modelDir;
    const run = await pipeline('feature-extraction', MODEL, { dtype: 'q8' });
    return async (texts: string[]) =>
      (await run(texts, { pooling: 'mean', normalize: true })).tolist() as number[][];
  };
  return async (texts) => {
    loading ??= load().catch((err) => {
      loading = null;
      throw err;
    });
    return (await loading)(texts);
  };
}

/** Long-term memory in one file on this computer; needs no database or cloud. */
export class LocalMemoryStore implements MemoryStore {
  private items: Saved[] | null = null;

  constructor(
    private readonly file: string,
    private readonly embed: Embed,
  ) {}

  async save({ sessionId, text, metadata = {} }: SaveInput): Promise<MemoryRecord> {
    const items = this.load();
    const same = items.find((m) => m.text.toLowerCase() === text.trim().toLowerCase());
    if (same) return publicPart(same);
    const [vector] = await this.vectors([`passage: ${text}`]);
    const item: Saved = {
      id: nanoid(16), sessionId, text: text.trim(), metadata, createdAt: Date.now(), vector,
    };
    this.write([...this.load(), item]);
    return publicPart(item);
  }

  async search(text: string, { limit = 8 }: SearchOptions = {}): Promise<SearchHit[]> {
    const items = this.load();
    if (items.length === 0) return [];
    const [query] = await this.vectors([`query: ${text}`]);
    const words = keywords(text);
    return items
      .map((m) => {
        const meaning =
          query && m.vector ? Math.max(0, (dot(query, m.vector) - UNRELATED) / (1 - UNRELATED)) : 0;
        const known = keywords(m.text);
        const shared = words.filter((w) => known.includes(w)).length / Math.max(1, words.length);
        return { ...publicPart(m), score: meaning + shared * 0.5 };
      })
      .filter((m) => m.score > 0.1)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  async list(limit = 50): Promise<MemoryRecord[]> {
    return this.load().slice(-limit).reverse().map(publicPart);
  }

  async delete(id: string): Promise<boolean> {
    const items = this.load();
    const kept = items.filter((m) => m.id !== id);
    if (kept.length === items.length) return false;
    this.write(kept);
    return true;
  }

  /** Drop what is held in memory, e.g. when the permission to read it ends. */
  forgetCache(): void {
    this.items = null;
  }

  /** Load the model ahead of the first search. Reads nothing personal. */
  async warm(): Promise<void> {
    await this.vectors(['query: hello']);
  }

  /** Without the model (first start offline) search still works, by words only. */
  private async vectors(texts: string[]): Promise<Array<number[] | undefined>> {
    try {
      return await this.embed(texts);
    } catch (err) {
      log.warn(`memory is searching by words only, its model could not load: ${(err as Error).message}`);
      return texts.map(() => undefined);
    }
  }

  private load(): Saved[] {
    if (this.items) return this.items;
    // A damaged file must fail loudly: treating it as empty would overwrite it.
    this.items = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as Saved[]) : [];
    return this.items;
  }

  private write(items: Saved[]): void {
    this.items = items;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(items), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
}

function publicPart({ vector: _, ...record }: Saved): MemoryRecord {
  return record;
}

const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * (b[i] ?? 0), 0);

const COMMON = new Set(
  'the a an and or of to in on is are was were be i me my you your it that this what who when where how do does did tell about have has with for at'.split(' '),
);

function keywords(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((w) => w.length > 1 && !COMMON.has(w)))];
}
