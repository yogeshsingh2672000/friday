import { Worker } from 'node:worker_threads';

export interface CliExit {
  /** Set when the executable could not be started. */
  spawnError?: { code?: string; message: string };
  stderr: string;
}

// Plain JS source because a worker cannot load this package's TypeScript.
const WORKER_SOURCE = `
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { parentPort, workerData } = require('node:worker_threads');
const { file, args, cwd, env } = workerData;

let stderr = '';
let done = false;
const finish = (spawnError) => {
  if (done) return;
  done = true;
  parentPort.postMessage({ exit: { spawnError, stderr: stderr.trim() } });
  parentPort.close();
};

const child = spawn(file, args, { cwd, env, windowsHide: true });
child.on('error', (err) => {
  if (child.pid === undefined) finish({ code: err.code, message: err.message });
});
child.on('close', () => finish());
child.stdin.on('error', () => {});
child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-2000)));
createInterface({ input: child.stdout }).on('line', (line) => parentPort.postMessage({ line }));
parentPort.on('message', (msg) => {
  if (msg.kill) {
    if (child.pid !== undefined) child.kill();
  } else {
    child.stdin.write(msg.write);
  }
});
`;

/**
 * A line-oriented child process hosted in its own worker thread. On Windows,
 * launching claude.exe blocks the calling thread for seconds while the file is
 * scanned; on the main thread that would freeze audio and the WebSocket.
 */
export class CliProcess {
  onLine: ((line: string) => void) | null = null;
  exit: CliExit | null = null;
  readonly exited: Promise<CliExit>;
  private readonly worker: Worker;

  constructor(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
    this.worker = new Worker(WORKER_SOURCE, {
      eval: true,
      execArgv: [],
      workerData: { file, args, cwd, env },
    });
    this.exited = new Promise((resolve) => {
      const settle = (exit: CliExit) => {
        this.exit ??= exit;
        resolve(this.exit);
      };
      this.worker.on('message', (msg: { line?: string; exit?: CliExit }) => {
        if (msg.exit) settle(msg.exit);
        else if (msg.line !== undefined) this.onLine?.(msg.line);
      });
      this.worker.on('error', (err) => settle({ spawnError: { message: err.message }, stderr: '' }));
      this.worker.on('exit', () => settle({ stderr: '' }));
    });
  }

  write(text: string): void {
    this.worker.postMessage({ write: text });
  }

  kill(): void {
    this.onLine = null;
    this.worker.postMessage({ kill: true });
  }
}
