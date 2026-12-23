import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '@friday/shared';
import { AgentRouter, ToolRegistry, type LLMProvider, type StreamEvent } from '@friday/llm';
import { FridayStateMachine } from './state-machine.js';
import { InterruptionManager } from './interruption.js';
import { Pipeline, type PipelineConfig, type PipelineEvents } from './pipeline.js';

function setup(run: LLMProvider['run']) {
  const llm: LLMProvider = { name: 'fake', model: 'm', supportsRouting: false, run, complete: async () => '' };
  const state = new FridayStateMachine();
  const bus = new EventBus<PipelineEvents>();
  const phases: string[] = [];
  const errors: string[] = [];
  let text = '';
  state.bus.on('phase', ({ phase }) => void phases.push(phase));
  bus.on('pipeline.error', ({ error }) => void errors.push(error.message));
  bus.on('assistant.delta', (d) => void (text += d.text));
  const cfg: PipelineConfig = {
    state,
    bus,
    llm,
    interrupts: new InterruptionManager(),
    registry: new ToolRegistry(),
    store: { search: async () => [] } as any,
    summariser: { compact: async (_: string, h: unknown) => h } as any,
    router: new AgentRouter(llm),
    deepgramApiKey: 'k',
    deepgramModel: 'm',
    deepgramLanguage: 'en',
    elevenLabsApiKey: '',
    elevenLabsVoiceId: '',
    elevenLabsModel: '',
    disableTts: true,
    maxTokens: 10,
  };
  const pipeline = new Pipeline(cfg);
  const say = async (t: string) => {
    await pipeline.beginTurn({ audio: false });
    pipeline.injectText(t);
    await pipeline.finishAudio();
  };
  return { cfg, pipeline, state, phases, errors, say, text: () => text };
}

describe('Pipeline', () => {
  it('routes and searches memory at the same time', async () => {
    const s = setup(async function* () {
      yield { type: 'text_delta', text: 'ok' };
    });
    let bothRunning = false;
    let running = 0;
    const slow = async <T>(value: T) => {
      running++;
      await new Promise((r) => setTimeout(r, 20));
      bothRunning ||= running === 2;
      running--;
      return value;
    };
    s.cfg.store = { search: () => slow([]) } as any;
    s.cfg.router = { route: () => slow({ agent: 'memory', reason: '' }) } as any;
    await s.say('hi');
    await vi.waitFor(() => expect(s.text()).toBe('ok'));
    expect(bothRunning).toBe(true);
  });

  it('forgets the conversation on clearHistory', async () => {
    const seen: number[] = [];
    const s = setup(async function* (opts) {
      seen.push(opts.messages.length);
      yield { type: 'text_delta', text: 'ok' };
    });
    for (const t of ['a', 'b']) {
      await s.say(t);
      await vi.waitFor(() => expect(s.state.phase).toBe('idle'));
    }
    s.pipeline.clearHistory();
    await s.say('c');
    await vi.waitFor(() => expect(s.state.phase).toBe('idle'));
    expect(seen).toEqual([1, 3, 1]);
  });

  it('waits for the last words before answering', async () => {
    const asked: unknown[] = [];
    const s = setup(async function* (opts) {
      asked.push(opts.messages.at(-1)?.content);
      yield { type: 'text_delta', text: 'ok' };
    });
    await s.pipeline.beginTurn({ audio: false });
    s.pipeline.injectText('hello');
    (s.pipeline as any).active.stt.finish = async () => {
      await new Promise((r) => setTimeout(r, 10));
      s.pipeline.injectText('world');
    };
    await s.pipeline.finishAudio();
    await vi.waitFor(() => expect(s.text()).toBe('ok'));
    expect(asked).toEqual(['hello world']);
  });

  it('does not retry a failing memory search on every turn', async () => {
    const s = setup(async function* () {
      yield { type: 'text_delta', text: 'ok' };
    });
    const search = vi.fn().mockRejectedValue(new Error('403'));
    s.cfg.store = { search } as any;
    for (const t of ['a', 'b']) {
      await s.say(t);
      await vi.waitFor(() => expect(s.state.phase).toBe('idle'));
    }
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('allows text before a tool call', async () => {
    const events: StreamEvent[] = [
      { type: 'text_delta', text: 'Let me check. ' },
      { type: 'tool_start', id: '1', name: 't' },
      { type: 'tool_done', id: '1', name: 't', input: {} },
      { type: 'tool_result', id: '1', name: 't', ok: true, output: 1, durationMs: 1 },
      { type: 'text_delta', text: 'Done.' },
    ];
    const s = setup(async function* () {
      yield* events;
    });
    await s.say('hi');
    await vi.waitFor(() => expect(s.state.phase).toBe('idle'));
    expect(s.errors).toEqual([]);
    expect(s.text()).toBe('Let me check. Done.');
    expect(s.phases).toEqual([
      'listening', 'transcribing', 'thinking', 'speaking', 'tool_calling', 'thinking', 'speaking', 'idle',
    ]);
  });

  it('an interrupted turn does not disturb the next one', async () => {
    const releases: Array<() => void> = [];
    const s = setup(async function* () {
      const n = releases.length;
      yield { type: 'text_delta', text: `start${n} ` };
      await new Promise<void>((r) => releases.push(r));
      yield { type: 'text_delta', text: `end${n} ` };
    });
    await s.say('one');
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    await s.say('two');
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases[0]!();
    await new Promise((r) => setTimeout(r, 20));
    expect(s.state.phase).toBe('speaking');
    releases[1]!();
    await vi.waitFor(() => expect(s.state.phase).toBe('idle'));
    expect(s.errors).toEqual([]);
    expect(s.text()).toBe('start0 start1 end1 ');
  });
});
