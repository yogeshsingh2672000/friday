import { getLogger } from '@friday/shared';
import { AGENTS, type AgentId } from './agents.js';
import type { LLMProvider } from './provider.js';

const log = getLogger('llm:router');

export interface RouterDecision {
  agent: AgentId;
  reason: string;
}

const SYSTEM = `You are Friday's request router. Read the user message and decide which specialist should handle it.

Agents:
- orchestrator: default for general dialogue, light Q&A, system commands.
- intelligence: deep reasoning, planning, multi-step problems, code/architecture, research.
- memory: explicit "remember this", "what did I say about X", "forget X".
- voice: pure text-to-speech rewriting (rare; usually used internally, not direct routing).
- ui: explicit requests to show / display / chart / open a panel.

Pick orchestrator if uncertain. Do not answer the message. Reply with the agent id only, in lowercase, and nothing else.`;

/**
 * Lightweight intent router. Asks for a bare agent id in plain text because
 * current Claude models reject forced tool_choice. Always returns a valid
 * AgentId — falls back to orchestrator on any failure.
 */
export class AgentRouter {
  constructor(private readonly llm: LLMProvider) {}

  async route(userText: string, signal?: AbortSignal): Promise<RouterDecision> {
    if (!this.llm.supportsRouting) {
      return { agent: 'orchestrator', reason: 'routing skipped for this provider' };
    }
    if (isSimple(userText)) return { agent: 'orchestrator', reason: 'short request' };
    try {
      const reply = await this.llm.complete({ system: SYSTEM, prompt: userText, signal });
      const agent = parseAgentId(reply);
      if (agent) return { agent, reason: 'routed' };
    } catch (err) {
      if (!signal?.aborted) log.warn({ err }, 'routing failed; falling back to orchestrator');
    }
    return { agent: 'orchestrator', reason: 'fallback' };
  }
}

const HARD = /\b(analy[sz]e|architect\w*|compare|debug|design|derive|evaluate|explain in detail|in depth|plan|prove|refactor|research|review|strategy|trade-?offs?|forget|remember|did i say)\b/i;

/** Most requests are short and plain. Asking a model who should answer them only costs time. */
export function isSimple(text: string): boolean {
  return text.length < 160 && !HARD.test(text);
}

export function parseAgentId(reply: string): AgentId | null {
  const id = reply.trim().toLowerCase().replace(/[^a-z]/g, '');
  return Object.hasOwn(AGENTS, id) ? (id as AgentId) : null;
}
