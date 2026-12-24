import { execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';

const NO_SECRETS = [':(exclude,glob)**/.env*', ':(exclude,glob)**/*.pem', ':(exclude,glob)**/*.key'];
const LIMIT = 14_000;

/** Reads git history and changes of the projects listed in .env. */
export class CodeReader {
  constructor(
    private readonly folders: string[],
    private readonly check: () => void,
  ) {}

  /** Projects by name: each listed folder, or the repositories directly inside it. */
  async projects(): Promise<Map<string, string>> {
    this.check();
    const found = new Map<string, string>();
    const isRepo = (dir: string) => stat(join(dir, '.git')).then(() => true, () => false);
    for (const folder of this.folders) {
      if (await isRepo(folder)) {
        found.set(basename(folder), folder);
        continue;
      }
      for (const e of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        const dir = join(folder, e.name);
        if (e.isDirectory() && (await isRepo(dir))) found.set(e.name, dir);
      }
    }
    return found;
  }

  async activity(since: string, project?: string) {
    const all = await this.projects();
    const chosen = project ? [[project, this.pick(all, project)] as const] : [...all];
    const out = await Promise.all(
      chosen.map(async ([name, dir]) => {
        const [branch, commits, changed] = await Promise.all([
          this.git(dir, ['branch', '--show-current']),
          this.git(dir, ['log', `--since=${since}`, '--max-count=40', '--date=short', '--stat=100', '--format=%n%h %ad %s']).catch(() => ''),
          this.git(dir, ['status', '--short']),
        ]);
        return { project: name, branch: branch.trim(), commits: commits.trim(), notCommitted: changed.trim() };
      }),
    );
    return out.filter((p) => project || p.commits || p.notCommitted);
  }

  /** Line-by-line changes: not committed yet, or of one commit. */
  async diff(project: string, commit?: string) {
    const dir = this.pick(await this.projects(), project);
    if (commit && !/^[0-9a-f]{4,40}$/i.test(commit)) throw new Error('Name a commit by its id.');
    const text = commit
      ? await this.git(dir, ['show', '--no-ext-diff', '--no-textconv', '--stat', '--patch', commit, '--', '.', ...NO_SECRETS])
      : await this.git(dir, ['diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--', '.', ...NO_SECRETS]);
    return { project, commit: commit ?? 'not committed yet', diff: text.slice(0, LIMIT), truncated: text.length > LIMIT };
  }

  async search(project: string, text: string) {
    const dir = this.pick(await this.projects(), project);
    const out = await this.git(dir, ['grep', '-n', '-i', '-I', '-F', '--max-count=5', '-e', text, '--', '.', ...NO_SECRETS]).catch(() => '');
    return { project, matches: out.split('\n').filter(Boolean).slice(0, 40).map((l) => l.slice(0, 240)) };
  }

  private pick(all: Map<string, string>, name: string): string {
    const key = [...all.keys()].find((k) => k.toLowerCase() === name.toLowerCase());
    if (!key) throw new Error(`Unknown project. Known: ${[...all.keys()].join(', ') || 'none'}.`);
    return all.get(key)!;
  }

  private git(dir: string, args: string[]): Promise<string> {
    this.check();
    // These settings stop a repository's own config from running programs.
    const safe = ['--no-optional-locks', '--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'log.showSignature=false'];
    return new Promise((resolve, reject) =>
      execFile(
        'git',
        [...safe, ...args],
        { cwd: dir, maxBuffer: 20_000_000, timeout: 15_000, windowsHide: true },
        (err, stdout, stderr) => (err ? reject(new Error(stderr.trim().split('\n')[0] || err.message)) : resolve(stdout)),
      ),
    );
  }
}
