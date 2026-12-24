import type Anthropic from '@anthropic-ai/sdk';
import { CancellationError, getLogger, type CancellationToken } from '@friday/shared';
import type { Effort } from './effort.js';
import type { AnthropicToolDescriptor, ToolContext, ToolRegistry } from './tool-registry.js';

const log = getLogger('llm:provider');

export interface StreamRunOptions {
  /** Conversation history (user + assistant turns). System lives separately. */
  messages: Anthropic.MessageParam[];
  /** Stable system prompt. */
  system?: string;
  /** Per-turn context (e.g. retrieved memories), kept apart so `system` stays stable. */
  context?: string;
  /** Model override for this run. */
  model?: string;
  maxTokens?: number;
  /** How long the model may think. */
  effort?: Effort;
  /** Only sent to models that still accept sampling parameters. */
  temperature?: number;
  tools?: AnthropicToolDescriptor[];
  /** Registry used to dispatch tool calls. Required if `tools` is set. */
  registry?: ToolRegistry;
  toolContext?: Omit<ToolContext, 'signal'>;
  /** Hard cap on tool-use loops to prevent runaway recursion. */
  maxToolIterations?: number;
  /** Cancellation token — aborts the in-flight request and stops the loop. */
  token?: CancellationToken;
}

export type StreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'text_done'; text: string }
  | { type: 'tool_start'; id: string; name: string }
  | { type: 'tool_input_delta'; id: string; partialJson: string }
  | { type: 'tool_done'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; output: unknown; durationMs: number }
  | { type: 'iteration_end'; stopReason: string | null }
  | { type: 'message_complete'; finalText: string; usage: { input: number; output: number } }
  | { type: 'error'; error: Error };

export interface CompleteOptions {
  system: string;
  prompt: string;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface WebResult {
  title: string;
  url: string;
  snippet: string;
}

export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  /** False when an extra routing call per turn would cost too much latency. */
  readonly supportsRouting: boolean;
  /** Stream one assistant turn, running tools until the model is done. */
  run(opts: StreamRunOptions): AsyncGenerator<StreamEvent, void, void>;
  /** One-shot text completion without tools. */
  complete(opts: CompleteOptions): Promise<string>;
  /** Search the web with the provider's own search, when it has one. */
  webSearch?(query: string, signal?: AbortSignal): Promise<WebResult[]>;
  /** Prepare for an upcoming `run` with the same system prompt and tools. */
  warm?(opts: { system: string; tools: AnthropicToolDescriptor[] }): Promise<void>;
  close?(): Promise<void>;
}

/** Turn a push-style producer into an async generator; failures become `error` events. */
export async function* streamEvents(
  produce: (push: (ev: StreamEvent) => void) => Promise<void>,
): AsyncGenerator<StreamEvent, void, void> {
  const queue: StreamEvent[] = [];
  let wake: (() => void) | null = null;
  let done = false;
  const notify = () => {
    wake?.();
    wake = null;
  };
  const push = (ev: StreamEvent) => {
    queue.push(ev);
    notify();
  };

  produce(push)
    .catch((err) => {
      const error = err instanceof Error ? err : new Error(String(err));
      if (!(error instanceof CancellationError)) log.error({ err: error }, 'llm run failed');
      push({ type: 'error', error });
    })
    .finally(() => {
      done = true;
      notify();
    });

  while (true) {
    const next = queue.shift();
    if (next) yield next;
    else if (done) return;
    else await new Promise<void>((resolve) => (wake = resolve));
  }
}

export function joinSystem(system?: string, context?: string): string | undefined {
  return [system, context].filter((s) => s && s.trim().length > 0).join('\n\n---\n\n') || undefined;
}

/** A picture returned by a tool, for the model to look at. */
export class ImageOutput {
  constructor(
    readonly data: string,
    readonly mediaType: 'image/jpeg' | 'image/png',
    readonly note: string,
  ) {}

  /** Keeps the picture itself out of logs, previews and text-only paths. */
  toJSON(): string {
    return this.note;
  }
}

/** A tool result as Messages API / MCP-neutral content. */
export function toolContent(out: unknown): string | Anthropic.ToolResultBlockParam['content'] {
  if (!(out instanceof ImageOutput)) return stringifyToolOutput(out);
  return [
    { type: 'text', text: out.note },
    { type: 'image', source: { type: 'base64', media_type: out.mediaType, data: out.data } },
  ];
}

export function stringifyToolOutput(out: unknown): string {
  if (typeof out === 'string') return out;
  try {
    return JSON.stringify(out, null, 2) ?? String(out);
  } catch {
    return String(out);
  }
}

export const SEARCH_PROMPT = `Search the web, then reply with only a JSON array of the 5 to 8 most useful results:
[{"title": "...", "url": "https://...", "snippet": "the relevant facts from that page in 1-3 sentences, with dates and numbers"}]
Use only pages that the search returned. No other text.

Search for: `;

export function parseSearchResults(text: string): WebResult[] {
  const json = /\[[\s\S]*\]/.exec(text)?.[0];
  if (!json) throw new Error('The search returned nothing usable.');
  return (JSON.parse(json) as WebResult[])
    .filter((r) => /^https?:\/\//.test(r?.url))
    .map((r) => ({ title: String(r.title ?? ''), url: r.url, snippet: String(r.snippet ?? '') }));
}
