import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CancellationError, getLogger } from '@friday/shared';
import { CliProcess, type CliExit } from './cli-process.js';
import type { AnthropicToolDescriptor } from './tool-registry.js';
import {
  parseSearchResults,
  SEARCH_PROMPT,
  streamEvents,
  stringifyToolOutput,
  type CompleteOptions,
  type LLMProvider,
  type StreamEvent,
  type StreamRunOptions,
  type WebResult,
} from './provider.js';
import { ToolMcpServer, type ToolSession } from './tool-mcp-server.js';

const log = getLogger('llm:claude-cli');
const MCP_PREFIX = 'mcp__friday__';

export interface ClaudeCliOptions {
  /** Path to the Claude Code executable. Defaults to `claude` on PATH. */
  cliPath?: string;
  /** Alias (`sonnet`, `opus`, `haiku`) or full model id. */
  model: string;
}

interface CliSession {
  key: string;
  child: CliProcess;
  tools: ToolSession;
}

/**
 * Runs turns through the user's own, unmodified Claude Code install
 * (`claude -p`), using whatever account `claude` is logged in to. Friday never
 * reads or stores that login.
 *
 * CLI startup takes seconds, so one idle process is kept waiting on stdin with
 * the system prompt and tools already loaded. A process serves a single turn.
 */
export class ClaudeCliClient implements LLMProvider {
  readonly name = 'claude-subscription';
  readonly model: string;
  readonly supportsRouting = false;
  private readonly cliPath: string;
  private readonly mcp = new ToolMcpServer();
  private spare: CliSession | null = null;
  private live = new Set<CliSession>();
  private closed = false;

  constructor(opts: ClaudeCliOptions) {
    this.model = opts.model;
    this.cliPath = opts.cliPath || 'claude';
  }

  async warm(opts: { system: string; tools: AnthropicToolDescriptor[] }): Promise<void> {
    const key = processKey(this.model, opts.system, opts.tools);
    if (this.closed || (this.spare?.key === key && !this.spare.child.exit)) return;
    const next = await this.start(this.model, opts.system, opts.tools);
    if (this.spare) this.stop(this.spare);
    this.spare = next;
  }

  run(opts: StreamRunOptions): AsyncGenerator<StreamEvent, void, void> {
    return streamEvents((push) => this.runInternal(opts, push));
  }

  async complete({ system, prompt, signal }: CompleteOptions): Promise<string> {
    const proc = await this.start(this.model, system, []);
    return this.exchange(proc, prompt, () => {}, signal);
  }

  /** Claude Code's own web search, in a process that has no other tool. */
  async webSearch(query: string, signal?: AbortSignal): Promise<WebResult[]> {
    const system = 'You are a web search engine.';
    const proc = await this.start(this.model, system, [], 'WebSearch');
    return parseSearchResults(await this.exchange(proc, SEARCH_PROMPT + query, () => {}, signal));
  }

  async close(): Promise<void> {
    this.closed = true;
    const running = [...this.live];
    for (const proc of running) this.stop(proc);
    // A process still being launched exits by itself once its stdin closes.
    await Promise.race([
      Promise.all(running.map((p) => p.child.exited)),
      new Promise((resolve) => setTimeout(resolve, 2000).unref()),
    ]);
    await this.mcp.close();
  }

  private async runInternal(
    opts: StreamRunOptions,
    push: (ev: StreamEvent) => void,
  ): Promise<void> {
    const { token, registry, toolContext, system = '', tools = [] } = opts;
    token?.throwIfCancelled();
    const signal = token?.toAbortSignal() ?? new AbortController().signal;
    const model = opts.model ?? this.model;

    const proc = await this.take(model, system, tools);
    // Launch the next process while this turn runs, so a quick follow-up is not
    // left waiting for the CLI to start.
    this.warm({ system, tools }).catch((err) => log.warn({ err }, 'could not pre-start claude'));
    if (registry && toolContext) {
      proc.tools.active = { registry, ctx: { ...toolContext, signal } };
    }
    try {
      // The waiting process was started with low effort; this changes it without a restart.
      if (opts.effort && opts.effort !== 'low') {
        const request = { subtype: 'apply_flag_settings', settings: { effortLevel: opts.effort } };
        proc.child.write(JSON.stringify({ type: 'control_request', request_id: 'effort', request }) + '\n');
      }
      await this.exchange(proc, buildPrompt(opts), push, signal);
    } catch (err) {
      if (token?.isCancelled) throw new CancellationError(token.reason);
      throw err;
    }
  }

  private async take(
    model: string,
    system: string,
    tools: AnthropicToolDescriptor[],
  ): Promise<CliSession> {
    const spare = this.spare;
    if (spare && spare.key === processKey(model, system, tools) && !spare.child.exit) {
      this.spare = null;
      return spare;
    }
    return this.start(model, system, tools);
  }

  private async start(
    model: string,
    system: string,
    tools: AnthropicToolDescriptor[],
    builtIn = '',
  ): Promise<CliSession> {
    const url = await this.mcp.url();
    const session = this.mcp.open(tools);
    // An empty directory keeps project CLAUDE.md files and hooks out of the turn.
    const cwd = join(tmpdir(), 'friday-claude');
    mkdirSync(cwd, { recursive: true });

    const args = [
      '-p',
      '--model', model,
      '--effort', 'low',
      '--system-prompt', system,
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--include-partial-messages',
      '--verbose',
      '--tools', builtIn,
      '--setting-sources', '',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--permission-mode', 'dontAsk',
    ];
    if (builtIn) args.push('--allowedTools', builtIn);
    if (tools.length > 0) {
      const config = {
        mcpServers: {
          friday: { type: 'http', url, headers: { Authorization: 'Bearer ${FRIDAY_MCP_KEY}' } },
        },
      };
      args.push('--mcp-config', JSON.stringify(config));
      args.push('--allowedTools', tools.map((t) => MCP_PREFIX + t.name).join(','));
    }

    const child = new CliProcess(this.cliPath, args, cwd, {
      ...childEnv(),
      FRIDAY_MCP_KEY: session.key,
      // A tool may be waiting for the user to answer a permission question.
      MCP_TOOL_TIMEOUT: '180000',
    });
    const proc: CliSession = { key: processKey(model, system, tools), child, tools: session };
    this.live.add(proc);
    void child.exited.then(() => this.forget(proc));
    if (this.closed) this.stop(proc);
    return proc;
  }

  /** Send one prompt and stream the reply; resolves to the final text. */
  private exchange(
    proc: CliSession,
    prompt: string,
    push: (ev: StreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    const { child } = proc;
    const tools = new Map<string, { name: string; startedAt: number }>();
    let openTool: { id: string; name: string; json: string } | null = null;

    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const settle = (finish: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        this.stop(proc);
        finish();
      };
      const fail = (message: string) => settle(() => reject(new Error(message)));
      const onAbort = () => settle(() => reject(new CancellationError(String(signal?.reason))));

      const onExit = ({ spawnError, stderr }: CliExit) => {
        const missing = spawnError?.code === 'ENOENT';
        fail(
          missing
            ? `Claude Code was not found at "${this.cliPath}". Install it, or set CLAUDE_CLI_PATH to the full path of claude.exe.`
            : `Claude Code stopped unexpectedly. ${spawnError?.message ?? stderr}`,
        );
      };

      const onStreamEvent = (ev: any) => {
        if (ev.type === 'content_block_start' && ev.content_block.type === 'tool_use') {
          const name = String(ev.content_block.name).replace(MCP_PREFIX, '');
          openTool = { id: ev.content_block.id, name, json: '' };
          push({ type: 'tool_start', id: openTool.id, name });
        } else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
          push({ type: 'text_delta', text: ev.delta.text });
        } else if (ev.type === 'content_block_delta' && ev.delta.type === 'input_json_delta') {
          if (openTool) openTool.json += ev.delta.partial_json;
        } else if (ev.type === 'content_block_stop' && openTool) {
          const { id, name, json } = openTool;
          openTool = null;
          tools.set(id, { name, startedAt: performance.now() });
          push({ type: 'tool_done', id, name, input: safeJson(json) });
        }
      };

      child.onLine = (line) => {
        const msg = safeJson(line) as any;
        if (msg.type === 'stream_event') {
          onStreamEvent(msg.event);
        } else if (msg.type === 'user' && Array.isArray(msg.message?.content)) {
          for (const block of msg.message.content) {
            const tool = block.type === 'tool_result' ? tools.get(block.tool_use_id) : undefined;
            if (!tool) continue;
            push({
              type: 'tool_result',
              id: block.tool_use_id,
              name: tool.name,
              ok: !block.is_error,
              output: toolText(block.content),
              durationMs: Math.round(performance.now() - tool.startedAt),
            });
          }
        } else if (msg.type === 'result') {
          if (msg.is_error || msg.subtype !== 'success') {
            fail(`Claude Code: ${msg.result || msg.errors?.join('; ') || msg.subtype}`);
            return;
          }
          const text = String(msg.result ?? '');
          push({
            type: 'message_complete',
            finalText: text,
            usage: { input: msg.usage?.input_tokens ?? 0, output: msg.usage?.output_tokens ?? 0 },
          });
          settle(() => resolve(text));
        }
      };

      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      void child.exited.then(onExit);
      child.write(
        JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n',
      );
    });
  }

  private stop(proc: CliSession): void {
    this.forget(proc);
    proc.child.kill();
  }

  private forget(proc: CliSession): void {
    this.live.delete(proc);
    this.mcp.release(proc.tools);
    if (this.spare === proc) this.spare = null;
  }
}

function processKey(model: string, system: string, tools: AnthropicToolDescriptor[]): string {
  return JSON.stringify([model, system, tools.map((t) => t.name)]);
}

/**
 * Drop provider credentials from the child's environment: an API key or a
 * Bedrock switch would override the subscription login, and the CLI has no use
 * for Friday's other secrets.
 */
export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const blocked =
    /^(ANTHROPIC_|AWS_|OPENAI_|DEEPGRAM_|SARVAM_|TAVILY_|EMAIL_|CALENDAR_|ELEVENLABS_|PICOVOICE_|DATABASE_URL$|CLAUDE_CODE_USE_)/i;
  return Object.fromEntries(Object.entries(env).filter(([k]) => !blocked.test(k)));
}

export function buildPrompt({ messages, context }: StreamRunOptions): string {
  const text = messages.map((m) => ({
    role: m.role,
    content: typeof m.content === 'string' ? m.content : stringifyToolOutput(m.content),
  }));
  const current = text.pop()?.content ?? '';
  const parts: string[] = [];
  if (text.length > 0) {
    const history = text.map((m) => `${m.role === 'user' ? 'User' : 'Friday'}: ${m.content}`);
    parts.push(`<conversation_so_far>\n${history.join('\n')}\n</conversation_so_far>`);
  }
  if (context?.trim()) parts.push(`<context>\n${context.trim()}\n</context>`);
  parts.push(current);
  return parts.join('\n\n');
}

function toolText(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.map((c) => c?.text ?? '').join('');
}

function safeJson(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}
