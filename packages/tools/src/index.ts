import { join } from 'node:path';
import { ToolRegistry, type LLMProvider } from '@friday/llm';
import type { MemoryStore } from '@friday/memory';
import type { EventBus, Scope } from '@friday/shared';
import { buildLearningTools } from './learning-tools.js';
import { buildMemoryTools } from './memory-tools.js';
import type { PermissionGate } from './permission-gate.js';
import { buildBriefingTool, buildPersonalTools, MeetingStore, type PersonalSources } from './personal-tools.js';
import { buildPlannerTools, type Planner } from './planner.js';
import { buildResearchTools, Researcher } from './research.js';
import { CalendarReader } from './sources/calendar.js';
import { CodeReader } from './sources/code.js';
import { EmailReader } from './sources/email.js';
import { FileReader } from './sources/files.js';
import { buildSystemTools } from './system-tools.js';
import { buildUITools, type UIEventMap } from './ui-tools.js';
import { buildWebTools, tavilySearch } from './web-tools.js';

export interface FridayToolsOptions {
  dataDir: string;
  gate: PermissionGate;
  planner: Planner;
  /** Already guarded by the `memory` permission. */
  store: MemoryStore;
  uiBus: EventBus<UIEventMap>;
  llm: Pick<LLMProvider, 'complete' | 'webSearch'>;
  captureScreen: () => Promise<string>;
  settings: {
    city: string;
    folders: string[];
    projects: string[];
    calendars: string[];
    email: { host: string; port: number; user: string; password: string };
    tavilyKey: string;
  };
}

export interface FridayTools {
  registry: ToolRegistry;
  meetings: MeetingStore;
  researcher: Researcher | null;
  /** Kinds of personal data that are set up. */
  ready: Set<Scope>;
}

/** The one place where every tool is registered. */
export function buildFridayTools(opts: FridayToolsOptions): FridayTools {
  const { gate, planner, settings, llm } = opts;
  const check = (scope: Scope) => () => gate.assert(scope);
  const { email } = settings;
  const sources: PersonalSources = {
    email: email.host && email.user && email.password ? new EmailReader(email, check('email')) : null,
    calendar: settings.calendars.length ? new CalendarReader(settings.calendars, check('calendar')) : null,
    files: settings.folders.length ? new FileReader(settings.folders, check('files')) : null,
    code: settings.projects.length ? new CodeReader(settings.projects, check('code')) : null,
    meetings: new MeetingStore(join(opts.dataDir, 'meetings'), check('meetings')),
    captureScreen: opts.captureScreen,
  };
  // Nothing read earlier may stay in memory once its permission has ended.
  gate.bus.on('changed', () => {
    if (!gate.has('files')) sources.files?.forgetCache();
    if (!gate.has('calendar')) sources.calendar?.forgetCache();
  });

  const search = settings.tavilyKey
    ? tavilySearch(settings.tavilyKey)
    : llm.webSearch
      ? (query: string, signal?: AbortSignal) => llm.webSearch!(query, signal)
      : null;
  const researcher = search ? new Researcher(search, (o) => llm.complete(o)) : null;

  const registry = new ToolRegistry(gate);
  registry.registerAll([
    ...buildSystemTools(),
    ...buildMemoryTools(opts.store),
    ...buildWebTools(search, settings.city),
    ...(researcher ? buildResearchTools(researcher) : []),
    ...buildPlannerTools(planner),
    ...buildPersonalTools(sources),
    buildBriefingTool(sources, gate, planner, settings.city),
    ...buildLearningTools(join(opts.dataDir, 'practice.json')),
    ...buildUITools(opts.uiBus),
  ]);

  const ready = new Set<Scope>(['memory', 'screen', 'meetings']);
  for (const scope of ['email', 'calendar', 'files', 'code'] as const) if (sources[scope]) ready.add(scope);
  return { registry, meetings: sources.meetings, researcher, ready };
}

export * from './permission-gate.js';
export * from './planner.js';
export * from './personal-tools.js';
export * from './research.js';
export * from './safe-get.js';
export * from './sources/calendar.js';
export * from './sources/code.js';
export * from './sources/email.js';
export * from './sources/files.js';
export * from './system-tools.js';
export * from './memory-tools.js';
export * from './web-tools.js';
export * from './ui-tools.js';
