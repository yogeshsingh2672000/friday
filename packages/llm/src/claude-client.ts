import AnthropicBedrock from '@anthropic-ai/bedrock-sdk';
import Anthropic from '@anthropic-ai/sdk';
import { CancellationError, getLogger } from '@friday/shared';
import type { Effort } from './effort.js';
import type { ToolContext } from './tool-registry.js';
import {
  joinSystem,
  streamEvents,
  parseSearchResults,
  SEARCH_PROMPT,
  toolContent,
  type CompleteOptions,
  type LLMProvider,
  type StreamEvent,
  type StreamRunOptions,
  type WebResult,
} from './provider.js';

type MessageParam = Anthropic.MessageParam;
type TextBlock = Anthropic.TextBlock;
type ContentBlock = Anthropic.ContentBlock;

const log = getLogger('llm:claude');

export type ClaudeClientOptions = {
  defaultModel: string;
  maxTokens?: number;
} & (
  | { transport: 'anthropic'; apiKey: string; baseURL?: string }
  | {
      transport: 'bedrock';
      region: string;
      accessKeyId: string;
      secretAccessKey: string;
      sessionToken?: string;
    }
);

/**
 * Claude over the Anthropic API or Bedrock, with a streaming tool-use loop: on
 * each iteration text deltas are streamed live, tool_use blocks run through the
 * registry, and the loop continues until the model stops asking for tools.
 */
export class ClaudeClient implements LLMProvider {
  readonly name: string;
  readonly model: string;
  readonly supportsRouting = true;
  private readonly client: Anthropic;
  private readonly defaultMaxTokens: number;

  constructor(opts: ClaudeClientOptions) {
    this.name = opts.transport;
    this.model = opts.defaultModel;
    this.defaultMaxTokens = opts.maxTokens ?? 4096;
    if (opts.transport === 'anthropic') this.webSearch = (q, signal) => this.search(q, signal);
    // The Bedrock client only swaps the transport; its messages API is identical.
    this.client =
      opts.transport === 'anthropic'
        ? new Anthropic({ apiKey: opts.apiKey, authToken: null, baseURL: opts.baseURL })
        : (new AnthropicBedrock({
            awsRegion: opts.region,
            awsAccessKey: opts.accessKeyId,
            awsSecretKey: opts.secretAccessKey,
            awsSessionToken: opts.sessionToken,
          }) as unknown as Anthropic);
  }

  run(opts: StreamRunOptions): AsyncGenerator<StreamEvent, void, void> {
    return streamEvents((push) => this.runInternal(opts, push));
  }

  async complete({ system, prompt, maxTokens = 1024, signal }: CompleteOptions): Promise<string> {
    const resp = await this.client.messages.create(
      {
        model: this.model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: 'user', content: prompt }],
        ...modelParams(this.model),
      },
      { signal },
    );
    return collectText(resp.content);
  }

  /** Anthropic's hosted search; Bedrock does not offer it. */
  webSearch = undefined as LLMProvider['webSearch'];

  private async search(query: string, signal?: AbortSignal): Promise<WebResult[]> {
    const resp = await this.client.messages.create(
      {
        model: this.model,
        max_tokens: 4096,
        messages: [{ role: 'user', content: SEARCH_PROMPT + query }],
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }],
        ...modelParams(this.model),
      },
      { signal },
    );
    return parseSearchResults(collectText(resp.content));
  }

  private async runInternal(opts: StreamRunOptions, push: (ev: StreamEvent) => void): Promise<void> {
    const {
      messages,
      system,
      context,
      model = this.model,
      maxTokens = this.defaultMaxTokens,
      temperature,
      tools,
      registry,
      toolContext,
      maxToolIterations = 6,
      token,
    } = opts;

    if (tools?.length && !registry) {
      throw new Error('ToolRegistry is required when tools are provided.');
    }

    const conversation: MessageParam[] = [...messages];
    let lastUsage = { input: 0, output: 0 };
    let finalText = '';

    for (let iter = 0; iter < maxToolIterations; iter++) {
      token?.throwIfCancelled();

      const stream = this.client.messages.stream(
        {
          model,
          max_tokens: maxTokens,
          ...modelParams(model, temperature, opts.effort),
          system: joinSystem(system, context),
          messages: conversation,
          tools: tools as any,
        },
        { signal: token?.toAbortSignal() },
      );

      const partialText: string[] = [];
      const toolUses: Array<{ id: string; name: string; jsonChunks: string[] }> = [];
      let currentTool: { id: string; name: string; jsonChunks: string[] } | null = null;
      let currentTextActive = false;

      try {
        for await (const event of stream) {
          token?.throwIfCancelled();

          switch (event.type) {
            case 'content_block_start': {
              const block = event.content_block;
              if (block.type === 'text') {
                currentTextActive = true;
              } else if (block.type === 'tool_use') {
                currentTool = { id: block.id, name: block.name, jsonChunks: [] };
                toolUses.push(currentTool);
                push({ type: 'tool_start', id: block.id, name: block.name });
              }
              break;
            }
            case 'content_block_delta': {
              const delta = event.delta;
              if (delta.type === 'text_delta') {
                partialText.push(delta.text);
                push({ type: 'text_delta', text: delta.text });
              } else if (delta.type === 'input_json_delta' && currentTool) {
                currentTool.jsonChunks.push(delta.partial_json ?? '');
                push({ type: 'tool_input_delta', id: currentTool.id, partialJson: delta.partial_json ?? '' });
              }
              break;
            }
            case 'content_block_stop': {
              if (currentTextActive) {
                currentTextActive = false;
                push({ type: 'text_done', text: partialText.join('') });
              } else if (currentTool) {
                const raw = currentTool.jsonChunks.join('');
                let parsed: unknown = {};
                try {
                  parsed = raw ? JSON.parse(raw) : {};
                } catch (err) {
                  log.warn({ err, raw, tool: currentTool.name }, 'failed to parse tool input JSON');
                }
                push({ type: 'tool_done', id: currentTool.id, name: currentTool.name, input: parsed });
                currentTool = null;
              }
              break;
            }
            case 'message_delta': {
              if (event.usage) {
                lastUsage.output = event.usage.output_tokens ?? lastUsage.output;
              }
              break;
            }
          }
        }
      } catch (err) {
        if (token?.isCancelled) throw new CancellationError(token.reason);
        throw err;
      }

      const finalMessage = await stream.finalMessage();
      lastUsage = {
        input: finalMessage.usage.input_tokens,
        output: finalMessage.usage.output_tokens,
      };
      const stopReason = finalMessage.stop_reason ?? null;
      finalText = collectText(finalMessage.content);

      push({ type: 'iteration_end', stopReason });
      if ((stopReason as string) === 'refusal') {
        throw new Error('Claude declined this request.');
      }

      // No tool calls — done.
      if (stopReason !== 'tool_use' || toolUses.length === 0) break;

      // Append assistant message (text + tool_use blocks) to conversation.
      conversation.push({ role: 'assistant', content: finalMessage.content });

      // Execute every tool call in parallel, preserve order in results.
      if (!registry || !toolContext) {
        throw new Error('Registry and toolContext are required to resolve tool_use.');
      }
      const ctx: ToolContext = {
        ...toolContext,
        signal: token?.toAbortSignal() ?? new AbortController().signal,
      };

      const calls = toolUses.map(async (tu) => {
        const started = performance.now();
        const raw = tu.jsonChunks.join('');
        let input: unknown = {};
        try {
          input = raw ? JSON.parse(raw) : {};
        } catch {}
        const result = await registry.invoke(tu.name, input, ctx);
        const durationMs = Math.round(performance.now() - started);
        push({
          type: 'tool_result',
          id: tu.id,
          name: tu.name,
          ok: result.ok,
          output: result.ok ? result.output : result.error,
          durationMs,
        });
        return { tu, result };
      });

      const settled = await Promise.all(calls);
      const userToolResults: ContentBlock[] = settled.map(({ tu, result }) => ({
        type: 'tool_result' as const,
        tool_use_id: tu.id,
        is_error: !result.ok,
        content: toolContent(result.ok ? result.output : result.error),
      })) as unknown as ContentBlock[];

      conversation.push({ role: 'user', content: userToolResults as any });
      // Loop again — Claude gets to react to tool results.
    }

    push({ type: 'message_complete', finalText, usage: lastUsage });
  }
}

function collectText(blocks: ContentBlock[]): string {
  let out = '';
  for (const b of blocks) {
    if (b.type === 'text') out += (b as TextBlock).text;
  }
  return out;
}

/**
 * Claude 5 models reject sampling parameters and take an effort level instead;
 * low effort keeps spoken replies fast. Claude 3 models are the reverse.
 */
function modelParams(model: string, temperature?: number, effort: Effort = 'low'): Record<string, unknown> {
  if (/claude-3/.test(model)) return temperature === undefined ? {} : { temperature };
  if (/claude-(opus|sonnet|haiku|fable)-5/.test(model)) return { output_config: { effort } };
  return {};
}
