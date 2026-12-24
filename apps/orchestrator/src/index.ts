import { config as dotenvConfig } from 'dotenv';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventBus, getLogger, loadConfig } from '@friday/shared';

// Locate the workspace `.env` by walking up from this source file. We can't
// rely on `dotenv/config` alone because pnpm sets cwd to apps/orchestrator/
// when running this script via the `dev` task, so the root `.env` is missed.
function loadWorkspaceEnv(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  let cur = here;
  for (let i = 0; i < 12; i++) {
    const envPath = join(cur, '.env');
    if (existsSync(envPath)) {
      dotenvConfig({ path: envPath });
      return envPath;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  // Fall back to default dotenv behaviour (cwd) as a last resort.
  dotenvConfig();
  return null;
}

const loadedEnvPath = loadWorkspaceEnv();
import { AGENTS, AgentRouter, buildSystem, createLLMProvider, missingProviderEnv } from '@friday/llm';
import {
  ConversationSummariser,
  LocalMemoryStore,
  VectorStore,
  createEmbeddingProvider,
  createLocalEmbedder,
  guardStore,
  shutdownPool,
  type MemoryStore,
} from '@friday/memory';
import { PermissionGate, Planner, buildFridayTools, type UIEventMap } from '@friday/tools';
import { MeetingRecorder } from './meeting.js';
import { PhoneLink } from './phone-link.js';
import { WakeWordDetector } from './wake-word.js';
import { createVoice } from './voice.js';
import { FridayStateMachine } from './state-machine.js';
import { InterruptionManager } from './interruption.js';
import { Pipeline, type PipelineEvents } from './pipeline.js';
import { WSServer } from './ws-server.js';
import { LifecycleManager } from './lifecycle.js';

const log = getLogger('orchestrator');

async function main() {
  const cfg = loadConfig();
  log.info(
    {
      envFile: loadedEnvPath ?? '(none — relying on process env)',
      llm: cfg.FRIDAY_LLM_PROVIDER,
      port: cfg.ORCHESTRATOR_PORT,
      host: cfg.ORCHESTRATOR_HOST,
    },
    'starting Friday orchestrator',
  );

  // Verify critical secrets up-front for a fast failure with a clear message.
  // ELEVENLABS_API_KEY is optional now — pipeline falls back to text-only.
  const missing = missingProviderEnv(cfg);
  if (!cfg.DEEPGRAM_API_KEY && !cfg.SARVAM_API_KEY) missing.push('SARVAM_API_KEY or DEEPGRAM_API_KEY');
  if (missing.length > 0) {
    log.error({ missing }, 'missing required env vars — copy .env.example to .env and fill them');
    process.exit(1);
  }
  const voice = createVoice(cfg);
  log.info(`voice: listening with ${voice.stt}, speaking with ${voice.tts ?? "the browser's voice"}`);
  if (cfg.SARVAM_API_KEY && cfg.FRIDAY_DISABLE_TTS) {
    log.warn('FRIDAY_DISABLE_TTS=true, so Sarvam only listens. Set it to false for its voice.');
  }

  const lifecycle = new LifecycleManager();
  lifecycle.attach();

  const dataDir = resolve(cfg.FRIDAY_DATA_DIR || join(loadedEnvPath ? dirname(loadedEnvPath) : '.', '.data'));
  const modelDir = join(dataDir, 'models');
  const gate = new PermissionGate({ file: join(dataDir, 'permissions.json') });

  let memory: MemoryStore;
  if (cfg.FRIDAY_MEMORY === 'local') {
    const local = new LocalMemoryStore(join(dataDir, 'memory.json'), createLocalEmbedder(modelDir));
    gate.bus.on('changed', () => {
      if (!gate.has('memory')) local.forgetCache();
    });
    void local.warm();
    memory = local;
  } else {
    const embedder = createEmbeddingProvider({
      region: cfg.AWS_REGION,
      accessKeyId: cfg.AWS_ACCESS_KEY_ID,
      secretAccessKey: cfg.AWS_SECRET_ACCESS_KEY,
      sessionToken: cfg.AWS_SESSION_TOKEN,
      modelId: cfg.BEDROCK_EMBEDDING_MODEL_ID,
    });
    const postgres = new VectorStore({ embedder });
    if (!(await postgres.ping())) {
      log.warn('postgres is not reachable, so memory will not work. Run `pnpm migrate`, or set FRIDAY_MEMORY=local.');
    }
    memory = postgres;
  }
  const store = guardStore(memory, () => gate.assert('memory'));

  const llm = createLLMProvider(cfg);
  log.info({ provider: llm.name, model: llm.model }, 'llm ready');
  const router = new AgentRouter(llm);
  const summariser = new ConversationSummariser({ complete: (o) => llm.complete(o), store });

  // Buses + tools + state.
  const uiBus = new EventBus<UIEventMap>();
  const pipelineBus = new EventBus<PipelineEvents>();
  const list = (value: string, separator: RegExp) => value.split(separator).map((v) => v.trim()).filter(Boolean);
  const planner = new Planner(join(dataDir, 'planner.json'));
  const { registry, meetings, researcher, canvas, skills, ready } = buildFridayTools({
    skillDirs: [resolve(dirname(fileURLToPath(import.meta.url)), '../../../skills'), join(dataDir, 'skills')],
    dataDir,
    gate,
    planner,
    store,
    uiBus,
    llm,
    captureScreen: () => ws.captureScreen(),
    settings: {
      city: cfg.FRIDAY_CITY,
      folders: list(cfg.FRIDAY_FOLDERS, /;/),
      projects: list(cfg.FRIDAY_PROJECTS, /;/),
      calendars: list(cfg.CALENDAR_ICS_URLS, /[\s,]+/),
      email: {
        host: cfg.EMAIL_IMAP_HOST,
        port: cfg.EMAIL_IMAP_PORT,
        user: cfg.EMAIL_USER,
        password: cfg.EMAIL_PASSWORD,
      },
      tavilyKey: cfg.TAVILY_API_KEY,
      pictures: { apiKey: cfg.OPENAI_API_KEY, model: cfg.FRIDAY_IMAGE_MODEL },
    },
  });
  const meeting = new MeetingRecorder({
    gate,
    store: meetings,
    createStt: voice.createStt,
    complete: (o) => llm.complete(o),
  });
  llm
    .warm?.({
      system: buildSystem(AGENTS.orchestrator),
      tools: registry.describe({ tags: AGENTS.orchestrator.toolTags }),
    })
    .catch((err) => log.warn({ err }, 'llm warm-up failed'));
  const state = new FridayStateMachine();
  const interrupts = new InterruptionManager();

  // Pipeline.
  const pipeline = new Pipeline({
    state,
    interrupts,
    bus: pipelineBus,
    registry,
    store,
    gate,
    summariser,
    llm,
    router,
    canvas,
    skills,
    createStt: voice.createStt,
    createTts: voice.createTts,
    maxTokens: cfg.FRIDAY_MAX_TOKENS,
  });

  const phone = new PhoneLink(
    join(dataDir, 'phone.json'),
    cfg.FRIDAY_PHONE_PORT,
    resolve(dirname(fileURLToPath(import.meta.url)), '../../renderer'),
  );

  // WS server.
  const ws = new WSServer({
    host: cfg.ORCHESTRATOR_HOST,
    port: cfg.ORCHESTRATOR_PORT,
    state,
    pipeline,
    pipelineBus,
    uiBus,
    llm: { provider: llm.name, model: llm.model },
    voice: { stt: voice.stt, tts: voice.tts },
    allowedOrigins: list(cfg.FRIDAY_ALLOWED_ORIGINS, /[\s,]+/),
    gate,
    ready,
    planner,
    researcher,
    canvas,
    skills,
    phone,
    meeting,
    wakeWord: new WakeWordDetector(modelDir),
    tools: registry.list().map(({ name, description }) => ({ name, description })),
  });
  gate.canAsk = () => ws.hasComputer;
  voice.onListeningChange = (stt, problem) => ws.listeningChanged(stt, problem);
  planner.canDeliver = () => ws.hasClient;
  await ws.start();
  planner.start();
  skills.watch();
  void phone.resume();

  lifecycle.register(async () => {
    planner.stop();
    skills.stopWatching();
    phone.turnOff(false);
    researcher?.stop();
    await pipeline.shutdown();
    await llm.close?.();
    await ws.stop();
    await shutdownPool();
  });

  log.info({ port: cfg.ORCHESTRATOR_PORT }, 'Friday is live — say the wake word in the renderer');
}

main().catch((err) => {
  log.error({ err }, 'fatal');
  process.exit(1);
});
