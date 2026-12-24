import { useFridayStore, type Mode } from './state-store';
import { describeToolInput, describeToolOutput, toolLabel } from './format';
import type { ToolCallSummary } from '@friday/shared';

export interface Step {
  id: string;
  label: string;
  /** What Friday is working with, e.g. the question or a tool's input. */
  detail?: string;
  result?: string;
  status: 'running' | 'done' | 'failed';
  startedAt: number;
  ms?: number;
}

export interface Activity {
  startedAt: number;
  endedAt: number | null;
  steps: Step[];
}

const update = (fn: (a: Activity) => Activity) =>
  useFridayStore.setState((s) => (s.activity ? { activity: fn(s.activity) } : {}));

/** Add a step, or change the one with the same id. */
function put(id: string, change: Partial<Step> & { label?: string }): void {
  const now = performance.now();
  update((a) => {
    const at = a.steps.findIndex((s) => s.id === id);
    if (at < 0) {
      const step: Step = { id, label: '', status: 'running', startedAt: now, ...change };
      return { ...a, steps: [...a.steps, step] };
    }
    const steps = [...a.steps];
    steps[at] = { ...steps[at], ...change };
    return { ...a, steps };
  });
}

function finish(id: string, status: Step['status'] = 'done'): void {
  const now = performance.now();
  update((a) => ({
    ...a,
    steps: a.steps.map((s) =>
      s.id === id && s.status === 'running' ? { ...s, status, ms: s.ms ?? Math.round(now - s.startedAt) } : s,
    ),
  }));
}

function finishAll(status: Step['status'] = 'done'): void {
  for (const s of useFridayStore.getState().activity?.steps ?? []) finish(s.id, status);
}

/** Pauses shorter than this are not worth a line of their own. */
const MIN_THOUGHT_MS = 200;

let thoughts = 0;

function think(): void {
  put(`think:${++thoughts}`, { label: 'Thinking' });
}

function doneThinking(): void {
  const id = `think:${thoughts}`;
  finish(id);
  update((a) => ({
    ...a,
    steps: a.steps.filter((s) => s.id !== id || s.status === 'running' || (s.ms ?? 0) >= MIN_THOUGHT_MS),
  }));
}

/** Records what Friday does during one turn, for the live activity window. */
export const activity = {
  begin(question?: string): void {
    useFridayStore.setState({
      activity: { startedAt: performance.now(), endedAt: null, steps: [] },
    });
    if (question) put('ask', { label: 'Read your message', detail: question, status: 'done' });
    else put('ask', { label: 'Listening to you' });
  },

  heard(text: string): void {
    put('ask', { detail: text });
  },

  thinking(): void {
    const steps = useFridayStore.getState().activity?.steps ?? [];
    if (steps.some((s) => s.id === 'ask' && s.status === 'running')) {
      put('ask', { label: 'Heard you' });
      finish('ask');
    }
    if (!steps.some((s) => s.id.startsWith('think:') && s.status === 'running')) think();
  },

  /** A step the server reports itself, such as the memory search. */
  server(step: { id: string; label: string; status: Step['status']; result?: string; ms?: number }): void {
    put(step.id, step);
  },

  tool(tool: ToolCallSummary): void {
    doneThinking();
    finish('write');
    const failed = tool.status === 'error';
    const done = failed || tool.status === 'success';
    put(tool.id, {
      label: toolLabel(tool.name),
      ...(tool.inputPreview && { detail: describeToolInput(tool.name, tool.inputPreview) }),
      ...(tool.outputPreview && { result: describeToolOutput(tool.name, tool.outputPreview) }),
      ...(done && { status: failed ? 'failed' : 'done', ms: tool.durationMs }),
    });
  },

  writing(text: string): void {
    doneThinking();
    const current = useFridayStore.getState().activity?.steps.find((s) => s.id === 'write');
    put('write', {
      label: 'Writing the answer',
      detail: (current?.detail ?? '') + text,
      ...(current?.status === 'done' && { status: 'running', ms: undefined, startedAt: performance.now() }),
    });
  },

  /** Follows the display mode, which also covers speech after the server is done. */
  mode(mode: Mode): void {
    const current = useFridayStore.getState().activity;
    if (!current || current.endedAt !== null) return;
    if (mode === 'speaking') {
      if (useFridayStore.getState().speaking) put('speak', { label: 'Speaking the answer' });
    } else if (mode === 'idle' || mode === 'offline' || mode === 'error') {
      // Idle is also reported for a moment before the first step begins.
      if (current.steps.length === 1 && mode === 'idle' && performance.now() - current.startedAt < 1500) return;
      finishAll(mode === 'idle' ? 'done' : 'failed');
      update((a) => ({ ...a, endedAt: performance.now() }));
    }
  },

  written(): void {
    finish('write');
  },
};
