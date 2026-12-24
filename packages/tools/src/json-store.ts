import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** One small JSON file, held in memory and rewritten whole on every change. */
export class JsonStore<T> {
  value: T;

  constructor(
    private readonly file: string,
    fallback: T,
  ) {
    this.value = fallback;
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (saved && typeof saved === 'object') this.value = saved;
    } catch {}
  }

  save(value: T = this.value): void {
    this.value = value;
    mkdirSync(dirname(this.file), { recursive: true });
    // Renaming is atomic, so a crash cannot leave a half-written file.
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
    renameSync(temp, this.file);
  }
}
