import { open, readdir, realpath, stat } from 'node:fs/promises';
import { basename, extname, join, relative, sep } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { extractText } from 'unpdf';
import { decodeEntities } from '../safe-get.js';

const TEXT = new Set(
  '.txt .md .markdown .csv .tsv .json .yaml .yml .xml .html .htm .log .ini .toml .rtf .tex .srt .js .ts .tsx .jsx .py .java .c .cpp .h .cs .go .rs .rb .php .sql .sh .ps1 .css'.split(' '),
);
const OFFICE = new Set(['.docx', '.pptx']);
const SKIP_FOLDERS = /^(node_modules|\..*|dist|build|out|target|venv|__pycache__|appdata|\$recycle\.bin|system volume information)$/i;
/** Never read, even with permission: passwords and keys have no place in a chat. */
const SECRET = /(^\.env|\.env$|^id_(rsa|dsa|ecdsa|ed25519)|\.(pem|key|pfx|p12|kdbx|ppk|jks|keystore)$|credential|password|secret|\btoken)/i;

const MAX_FILES = 5000;
const MAX_SIZE = 25_000_000;
const SCAN_MS = 20_000;
const CHUNK = 900;

export interface FileMatch {
  path: string;
  modified: string;
  passage?: string;
}

/** Finds and reads documents, only inside the folders listed in .env. */
export class FileReader {
  /** Text already extracted, dropped when the permission ends. */
  private texts = new Map<string, { mtime: number; text: string }>();

  constructor(
    private readonly folders: string[],
    private readonly check: () => void,
  ) {}

  forgetCache(): void {
    this.texts.clear();
  }

  async search(query: string, limit = 6): Promise<{ matches: FileMatch[]; searched: number; complete: boolean }> {
    this.check();
    const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{M}\p{N}]{2,}/gu) ?? [])];
    if (words.length === 0) throw new Error('Say what to look for.');
    const stopAt = Date.now() + SCAN_MS;
    const files = await this.walk();
    // File names that match are the likeliest answers, so read those first.
    const named = (path: string) => words.filter((w) => basename(path).toLowerCase().includes(w)).length;
    files.sort((a, b) => named(b.path) - named(a.path) || b.mtime - a.mtime);

    const chunks: Array<{ path: string; mtime: number; text: string; lower: string; name: number }> = [];
    let searched = 0;
    for (const file of files) {
      if (Date.now() > stopAt) break;
      const text = await this.text(file.path, file.mtime, file.size).catch(() => '');
      searched++;
      const name = named(file.path);
      if (name > 0) chunks.push({ ...file, text: '', lower: '', name });
      for (let i = 0; i < text.length; i += CHUNK - 150) {
        const part = text.slice(i, i + CHUNK);
        const lower = part.toLowerCase();
        if (words.some((w) => lower.includes(w))) chunks.push({ ...file, text: part, lower, name });
      }
    }
    // Rare words say more about a passage than common ones.
    const weight = words.map((w) => {
      const having = chunks.filter((c) => c.lower.includes(w)).length;
      return Math.log(1 + (chunks.length + 1) / (having + 0.5));
    });
    const scored = chunks
      .map((c) => ({
        c,
        score:
          words.reduce((sum, w, i) => sum + (c.lower.includes(w) ? weight[i]! : 0), 0) + c.name * 1.5,
      }))
      .sort((a, b) => b.score - a.score);
    const perFile = new Map<string, number>();
    const matches: FileMatch[] = [];
    for (const { c } of scored) {
      const used = perFile.get(c.path) ?? 0;
      if (used >= 2 || (used > 0 && !c.text)) continue;
      perFile.set(c.path, used + 1);
      matches.push({
        path: c.path,
        modified: new Date(c.mtime).toISOString().slice(0, 10),
        ...(c.text && { passage: c.text.replace(/\s+/g, ' ').trim() }),
      });
      if (matches.length >= limit) break;
    }
    return { matches, searched, complete: searched === files.length };
  }

  async read(path: string, from = 0): Promise<{ path: string; text: string; length: number; next: number | null }> {
    this.check();
    const real = await this.inside(path);
    const info = await stat(real);
    const text = await this.text(real, info.mtimeMs, info.size);
    const part = text.slice(from, from + 15_000);
    const next = from + part.length < text.length ? from + part.length : null;
    return { path: real, text: part, length: text.length, next };
  }

  /** The real location of `path`, which must be in an allowed folder after following links. */
  private async inside(path: string): Promise<string> {
    const real = await realpath(path).catch(() => {
      throw new Error('That file was not found.');
    });
    for (const folder of this.folders) {
      const root = await realpath(folder).catch(() => null);
      if (!root) continue;
      const inner = relative(root, real);
      if (inner && !inner.startsWith('..') && !inner.includes(':')) {
        if (inner.split(sep).some((part) => SECRET.test(part))) {
          throw new Error('That file looks like it holds passwords or keys, which Friday never reads.');
        }
        return real;
      }
    }
    throw new Error('That file is outside the folders you allowed in FRIDAY_FOLDERS.');
  }

  private async walk(): Promise<Array<{ path: string; mtime: number; size: number }>> {
    const files: Array<{ path: string; mtime: number; size: number }> = [];
    const queue = [...this.folders];
    let reachable = 0;
    while (queue.length > 0 && files.length < MAX_FILES) {
      const dir = queue.shift()!;
      this.check();
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
      if (!entries) continue;
      reachable++;
      for (const e of entries) {
        const path = join(dir, e.name);
        // Links are not followed: they could lead out of the allowed folder.
        if (e.isDirectory() && !SKIP_FOLDERS.test(e.name) && !SECRET.test(e.name)) queue.push(path);
        else if (e.isFile() && !SECRET.test(e.name) && supported(e.name)) {
          const info = await stat(path).catch(() => null);
          if (info && info.size <= MAX_SIZE) files.push({ path, mtime: info.mtimeMs, size: info.size });
        }
      }
    }
    if (reachable === 0) throw new Error('None of the folders in FRIDAY_FOLDERS could be opened.');
    return files;
  }

  private async text(path: string, mtime: number, size: number): Promise<string> {
    const known = this.texts.get(path);
    if (known?.mtime === mtime) return known.text;
    if (!supported(path)) throw new Error('Friday cannot read this type of file.');
    if (size > MAX_SIZE) throw new Error('That file is too large.');
    this.check();
    const handle = await open(path, 'r');
    let data: Buffer;
    try {
      data = await handle.readFile();
    } finally {
      await handle.close();
    }
    const text = await toText(extname(path).toLowerCase(), data);
    this.check();
    this.texts.set(path, { mtime, text });
    return text;
  }
}

const supported = (name: string) => {
  const ext = extname(name).toLowerCase();
  return TEXT.has(ext) || OFFICE.has(ext) || ext === '.pdf';
};

async function toText(ext: string, data: Buffer): Promise<string> {
  if (ext === '.pdf') return (await extractText(new Uint8Array(data), { mergePages: true })).text;
  if (OFFICE.has(ext)) {
    const parts = unzipSync(new Uint8Array(data), {
      filter: (f) => /^(word\/document|ppt\/slides\/slide\d+)\.xml$/.test(f.name) && f.originalSize < 50_000_000,
    });
    return Object.keys(parts)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((name) =>
        decodeEntities(
          strFromU8(parts[name]!)
            .replace(/<w:tab\/>/g, ' ')
            .replace(/<\/(w|a):p>/g, '\n')
            .replace(/<[^>]+>/g, ''),
        ),
      )
      .join('\n\n');
  }
  return data.toString('utf8');
}
