import OpenAI from 'openai';
import { CancellationError } from '@friday/shared';
import {
  ImageOutput,
  joinSystem,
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

type InputItem = OpenAI.Responses.ResponseInputItem;
type FunctionCall = OpenAI.Responses.ResponseFunctionToolCall;

export interface OpenAIClientOptions {
  apiKey: string;
  defaultModel: string;
  maxTokens?: number;
  baseURL?: string;
}

/** OpenAI Responses API with the same streaming tool-use loop as ClaudeClient. */
export class OpenAIClient implements LLMProvider {
  readonly name = 'openai';
  readonly model: string;
  readonly supportsRouting = true;
  private readonly client: OpenAI;
  private readonly maxTokens: number;

  constructor(opts: OpenAIClientOptions) {
    this.client = new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseURL });
    this.model = opts.defaultModel;
    this.maxTokens = opts.maxTokens ?? 4096;
  }

  run(opts: StreamRunOptions): AsyncGenerator<StreamEvent, void, void> {
    return streamEvents((push) => this.runInternal(opts, push));
  }

  async complete({ system, prompt, maxTokens = 1024, signal }: CompleteOptions): Promise<string> {
    const resp = await this.client.responses.create(
      { model: this.model, instructions: system, input: prompt, max_output_tokens: maxTokens },
      { signal },
    );
    return resp.output_text;
  }

  async webSearch(query: string, signal?: AbortSignal): Promise<WebResult[]> {
    const resp = await this.client.responses.create(
      {
        model: this.model,
        input: SEARCH_PROMPT + query,
        tools: [{ type: 'web_search' } as unknown as OpenAI.Responses.Tool],
      },
      { signal },
    );
    return parseSearchResults(resp.output_text);
  }

  private async runInternal(
    opts: StreamRunOptions,
    push: (ev: StreamEvent) => void,
  ): Promise<void> {
    const { registry, toolContext, token } = opts;
    const signal = token?.toAbortSignal();
    let input: InputItem[] = opts.messages.map((m) => ({
      role: m.role,
      content: typeof m.content === 'string' ? m.content : stringifyToolOutput(m.content),
    }));
    let previousResponseId: string | undefined;
    let finalText = '';
    const usage = { input: 0, output: 0 };

    for (let iter = 0; iter < (opts.maxToolIterations ?? 6); iter++) {
      token?.throwIfCancelled();
      const calls: FunctionCall[] = [];
      let response: OpenAI.Responses.Response | null = null;
      finalText = '';

      try {
        const stream = await this.client.responses.create(
          {
            model: opts.model ?? this.model,
            ...(/^(gpt-5|o\d)/.test(opts.model ?? this.model) && { reasoning: { effort: opts.effort ?? 'low' } }),
            instructions: joinSystem(opts.system, opts.context),
            input,
            previous_response_id: previousResponseId,
            max_output_tokens: opts.maxTokens ?? this.maxTokens,
            tools: opts.tools?.map((t) => ({
              type: 'function' as const,
              name: t.name,
              description: t.description,
              parameters: t.input_schema,
              strict: false,
            })),
            stream: true,
          },
          { signal },
        );

        for await (const ev of stream) {
          token?.throwIfCancelled();
          if (ev.type === 'response.output_text.delta') {
            finalText += ev.delta;
            push({ type: 'text_delta', text: ev.delta });
          } else if (ev.type === 'response.output_item.added' && ev.item.type === 'function_call') {
            push({ type: 'tool_start', id: ev.item.call_id, name: ev.item.name });
          } else if (ev.type === 'response.output_item.done' && ev.item.type === 'function_call') {
            calls.push(ev.item);
            push({
              type: 'tool_done',
              id: ev.item.call_id,
              name: ev.item.name,
              input: parseArguments(ev.item.arguments).value,
            });
          } else if (ev.type === 'response.completed' || ev.type === 'response.incomplete') {
            response = ev.response;
          } else if (ev.type === 'response.failed') {
            throw new Error(ev.response.error?.message ?? 'OpenAI response failed.');
          } else if (ev.type === 'error') {
            throw new Error(ev.message);
          }
        }
      } catch (err) {
        if (token?.isCancelled) throw new CancellationError(token.reason);
        throw err;
      }

      if (token?.isCancelled) throw new CancellationError(token.reason);
      if (!response) throw new Error('OpenAI stream ended before the response completed.');
      usage.input = response.usage?.input_tokens ?? usage.input;
      usage.output = response.usage?.output_tokens ?? usage.output;
      push({ type: 'iteration_end', stopReason: response.status ?? null });
      if (calls.length === 0 || response.status !== 'completed') break;
      if (!registry || !toolContext) {
        throw new Error('Registry and toolContext are required to run tools.');
      }

      const ctx = { ...toolContext, signal: signal ?? new AbortController().signal };
      input = await Promise.all(
        calls.map(async (call): Promise<InputItem> => {
          const started = performance.now();
          const args = parseArguments(call.arguments);
          const result = args.ok
            ? await registry.invoke(call.name, args.value, ctx)
            : { ok: false as const, error: 'Tool arguments were not valid JSON.' };
          const output = result.ok ? result.output : result.error;
          push({
            type: 'tool_result',
            id: call.call_id,
            name: call.name,
            ok: result.ok,
            output,
            durationMs: Math.round(performance.now() - started),
          });
          return {
            type: 'function_call_output',
            call_id: call.call_id,
            output: (!result.ok
              ? `Error: ${result.error}`
              : output instanceof ImageOutput
                ? [
                    { type: 'input_text', text: output.note },
                    { type: 'input_image', image_url: `data:${output.mediaType};base64,${output.data}` },
                  ]
                : stringifyToolOutput(output)) as string,
          };
        }),
      );
      previousResponseId = response.id;
    }

    push({ type: 'message_complete', finalText, usage });
  }
}

function parseArguments(raw: string): { ok: boolean; value: unknown } {
  try {
    return { ok: true, value: raw ? JSON.parse(raw) : {} };
  } catch {
    return { ok: false, value: {} };
  }
}
