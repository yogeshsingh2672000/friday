import { Worker } from 'node:worker_threads';
import { defineTool, z, type AnyToolDefinition } from '@friday/llm';
import { blockSchema, type CanvasStore } from './canvas.js';

const LIMIT_MS = 8000;
const MAX_OUTPUT = 12_000;

// Plain JS source because a worker cannot load this package's TypeScript.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { getQuickJS, shouldInterruptAfterDeadline } = require('node:module').createRequire(workerData.from)('quickjs-emscripten');
(async () => {
  const quick = await getQuickJS();
  const runtime = quick.newRuntime();
  runtime.setMemoryLimit(128 * 1024 * 1024);
  runtime.setMaxStackSize(1024 * 1024);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + workerData.limit));
  const vm = runtime.newContext();
  const prelude = \`
    globalThis.__out = []; globalThis.__shown = null;
    const text = (v) => typeof v === 'string' ? v : v === undefined ? 'undefined' : JSON.stringify(v);
    const print = (...a) => { if (__out.length < 400) __out.push(a.map(text).join(' ')); };
    globalThis.print = print; globalThis.console = { log: print, info: print, warn: print, error: print };
    globalThis.show = (title, blocks) => { __shown = { title, blocks: Array.isArray(blocks) ? blocks : [blocks] }; };
  \`;
  const read = (code) => {
    const r = vm.evalCode(code);
    if (r.error) { const e = vm.dump(r.error); r.error.dispose(); return { error: e && e.message ? (e.name + ': ' + e.message) : String(e) }; }
    const value = vm.dump(r.value); r.value.dispose(); return { value };
  };
  read(prelude);
  const run = read(workerData.code);
  const done = read('JSON.stringify({ out: __out, shown: __shown })');
  parentPort.postMessage({ error: run.error, value: run.value, ...(done.value ? JSON.parse(done.value) : { out: [], shown: null }) });
})().catch((err) => parentPort.postMessage({ error: String(err && err.message || err), out: [], shown: null }));
`;

export interface CodeResult {
  output: string;
  value?: unknown;
  error?: string;
  shown: { title: string; blocks: unknown[] } | null;
}

/**
 * Runs a program in its own JavaScript engine (QuickJS in WebAssembly). It has
 * no files, network, modules or clock-based waiting: only calculation.
 */
export function runCode(code: string, signal?: AbortSignal, limit = LIMIT_MS): Promise<CodeResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true, execArgv: [], env: {},
      workerData: { code, limit, from: import.meta.url },
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    const end = (finish: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      void worker.terminate();
      finish();
    };
    const onAbort = () => end(() => reject(new Error('Stopped.')));
    const timer = setTimeout(() => end(() => resolve({ output: '', error: 'The program took too long.', shown: null })), limit + 3000);
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.once('error', (err) => end(() => reject(err)));
    worker.once('message', (m: { error?: string; value?: unknown; out: string[]; shown: CodeResult['shown'] }) =>
      end(() => resolve({
        output: m.out.join('\n').slice(0, MAX_OUTPUT),
        ...(m.value !== undefined && { value: m.value }),
        ...(m.error && { error: /interrupted/.test(m.error) ? 'The program took too long.' : m.error }),
        shown: m.shown,
      })),
    );
  });
}

export function buildCodeTools(canvas: CanvasStore): AnyToolDefinition[] {
  return [
    defineTool({
      name: 'run_code',
      description:
        'Write and run a small JavaScript program for exact answers: counting, dates, statistics, simulations, puzzles, tables of numbers. It runs in a sealed box without files or internet. Print with print(...); the last expression is returned too. To draw results directly, call show(title, blocks) with canvas_show blocks, e.g. show("Growth", {type:"chart", kind:"line", labels, series:[{name:"Value", values}]}).',
      tags: ['compute'],
      effect: 'friday',
      input: z.object({ code: z.string().min(1).max(20_000) }),
      run: async ({ code }, ctx) => {
        const { shown, ...result } = await runCode(code, ctx.signal);
        if (result.error) throw new Error(`${result.error}${result.output ? `\nPrinted before that:\n${result.output}` : ''}`);
        if (!shown) return result;
        const parsed = z.array(blockSchema).min(1).max(12).safeParse(shown.blocks);
        if (!parsed.success) {
          const at = parsed.error.issues[0]!;
          return { ...result, notShown: `show() was given something wrong at ${at.path.join('.')}: ${at.message}` };
        }
        const { notes } = await canvas.show(String(shown.title).slice(0, 100), parsed.data.filter((b) => b.type !== 'map'), ctx.turnId, ctx.signal);
        return { ...result, shownOnCanvas: true, notes };
      },
    }),
  ];
}
