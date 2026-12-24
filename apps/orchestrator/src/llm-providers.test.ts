import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CancellationSource } from '@friday/shared';
import {
  ClaudeCliClient,
  ClaudeClient,
  OpenAIClient,
  ToolRegistry,
  buildPrompt,
  childEnv,
  defineTool,
  parseAgentId,
  z,
  type LLMProvider,
  type StreamEvent,
} from '@friday/llm';

let server: Server | null = null;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = null;
});

/** Serves one canned SSE reply per request and records the request bodies. */
async function fakeApi(replies: object[][]) {
  const requests: any[] = [];
  server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    requests.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const ev of replies[requests.length - 1] ?? []) {
      res.write(`event: ${(ev as any).type}\ndata: ${JSON.stringify(ev)}\n\n`);
    }
    res.end();
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return { requests, url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}` };
}

const registry = new ToolRegistry().register(
  defineTool({
    name: 'add',
    description: 'Add',
    effect: 'read',
    input: z.object({ a: z.number(), b: z.number() }),
    run: async ({ a, b }) => a + b,
  }),
);

async function runWithTool(llm: LLMProvider): Promise<StreamEvent[]> {
  const token = new CancellationSource().token;
  const events: StreamEvent[] = [];
  for await (const ev of llm.run({
    system: 'sys',
    context: 'memory',
    messages: [{ role: 'user', content: '2+3?' }],
    temperature: 0.2,
    tools: registry.describe(),
    registry,
    toolContext: { sessionId: 's', turnId: 't', token },
    token,
  })) {
    events.push(ev);
  }
  return events;
}

const types = (events: StreamEvent[]) =>
  events.map((e) => e.type).filter((t) => !['tool_input_delta', 'iteration_end', 'text_done'].includes(t));

const EXPECTED = ['text_delta', 'tool_start', 'tool_done', 'tool_result', 'text_delta', 'message_complete'];

describe('LLM providers', () => {
  it('OpenAI streams text, runs a tool, and continues', async () => {
    const call = { type: 'function_call', id: 'fc', call_id: 'c1', name: 'add', arguments: '{"a":2,"b":3}' };
    const done = (id: string, output: object[]) => ({
      type: 'response.completed',
      response: { id, status: 'completed', output, usage: { input_tokens: 1, output_tokens: 2 } },
    });
    const { requests, url } = await fakeApi([
      [
        { type: 'response.output_text.delta', delta: 'Checking.' },
        { type: 'response.output_item.added', item: { ...call, arguments: '' } },
        { type: 'response.output_item.done', item: call },
        done('r1', [call]),
      ],
      [{ type: 'response.output_text.delta', delta: 'Five.' }, done('r2', [])],
    ]);
    const events = await runWithTool(new OpenAIClient({ apiKey: 'k', defaultModel: 'm', baseURL: url }));
    expect(types(events)).toEqual(EXPECTED);
    expect(events.at(-1)).toMatchObject({ finalText: 'Five.' });
    expect(requests[0].instructions).toContain('memory');
    expect(requests[1]).toMatchObject({
      previous_response_id: 'r1',
      input: [{ type: 'function_call_output', call_id: 'c1', output: '5' }],
    });
  });

  it('Anthropic streams text, runs a tool, and omits sampling parameters', async () => {
    const start = {
      type: 'message_start',
      message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } },
    };
    const text = (index: number, t: string) => [
      { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index, delta: { type: 'text_delta', text: t } },
      { type: 'content_block_stop', index },
    ];
    const end = (stop_reason: string) => [
      { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ];
    const { requests, url } = await fakeApi([
      [
        start,
        ...text(0, 'Checking.'),
        { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'c1', name: 'add', input: {} } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"a":2,"b":3}' } },
        { type: 'content_block_stop', index: 1 },
        ...end('tool_use'),
      ],
      [start, ...text(0, 'Five.'), ...end('end_turn')],
    ]);
    const events = await runWithTool(
      new ClaudeClient({ transport: 'anthropic', apiKey: 'k', baseURL: url, defaultModel: 'claude-opus-5-6' }),
    );
    expect(types(events)).toEqual(EXPECTED);
    expect(requests[0]).not.toHaveProperty('temperature');
    expect(requests[0].output_config).toEqual({ effort: 'low' });
    expect(requests[1].messages.at(-1).content[0]).toMatchObject({ tool_use_id: 'c1', content: '5' });
  });

  it('reports a missing Claude Code install clearly', async () => {
    const llm = new ClaudeCliClient({ cliPath: 'no-such-claude-binary', model: 'sonnet' });
    const events = await runWithTool(llm);
    await llm.close();
    expect(events).toHaveLength(1);
    expect((events[0] as { error: Error }).error.message).toContain('CLAUDE_CLI_PATH');
  });

  it('keeps credentials that would override the subscription out of the CLI', () => {
    expect(
      childEnv({ PATH: 'p', ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'r', DATABASE_URL: 'd' }),
    ).toEqual({ PATH: 'p' });
  });

  it('builds the CLI prompt with history and context before the current message', () => {
    const prompt = buildPrompt({
      messages: [
        { role: 'user', content: 'one' },
        { role: 'assistant', content: 'two' },
        { role: 'user', content: 'three' },
      ],
      context: 'fact',
    });
    expect(prompt).toMatch(/User: one\nFriday: two[\s\S]*fact[\s\S]*three$/);
  });

  it('parses router replies strictly', () => {
    expect(parseAgentId(' Memory.\n')).toBe('memory');
    expect(parseAgentId('constructor')).toBeNull();
    expect(parseAgentId('I think memory')).toBeNull();
  });
});
