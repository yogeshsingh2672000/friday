import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  FRIDAY_LLM_PROVIDER: z
    .enum(['claude-subscription', 'anthropic', 'openai', 'bedrock'])
    .default('bedrock'),
  CLAUDE_CLI_PATH: z.string().default(''),
  CLAUDE_CLI_MODEL: z.string().default('sonnet'),
  ANTHROPIC_API_KEY: z.string().default(''),
  ANTHROPIC_MODEL: z.string().default('claude-opus-5-6'),
  OPENAI_API_KEY: z.string().default(''),
  OPENAI_MODEL: z.string().default('gpt-5.4-mini'),

  // AWS / Bedrock
  AWS_ACCESS_KEY_ID: z.string().default(''),
  AWS_SECRET_ACCESS_KEY: z.string().default(''),
  AWS_REGION: z.string().default('us-east-1'),
  AWS_SESSION_TOKEN: z.string().optional(),

  BEDROCK_MODEL_ID: z.string().default('anthropic.claude-3-sonnet-20240229-v1:0'),
  BEDROCK_EMBEDDING_MODEL_ID: z.string().default('cohere.embed-multilingual-v3'),
  FRIDAY_MAX_TOKENS: z.coerce.number().int().positive().default(4096),

  DEEPGRAM_API_KEY: z.string().default(''),
  DEEPGRAM_MODEL: z.string().default('nova-2'),
  DEEPGRAM_LANGUAGE: z.string().default('en-US'),

  // With a key, Sarvam does both listening and speaking.
  SARVAM_API_KEY: z.string().default(''),
  SARVAM_LANGUAGE: z.string().default('en-IN'),
  SARVAM_STT_MODEL: z.string().default('saaras:v4'),
  SARVAM_TTS_MODEL: z.string().default('bulbul:v4-flash'),
  SARVAM_VOICE: z.string().default('aparna_en_companion'),

  ELEVENLABS_API_KEY: z.string().default(''),
  ELEVENLABS_VOICE_ID: z.string().default('21m00Tcm4TlvDq8ikWAM'),
  ELEVENLABS_MODEL: z.string().default('eleven_turbo_v2_5'),
  // Set to 'true' to skip TTS entirely. Useful when ElevenLabs is out of
  // credits or you want a silent text-only experience.
  FRIDAY_DISABLE_TTS: z
    .union([z.boolean(), z.string()])
    .default(false)
    .transform((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v)),

  // Where Friday keeps its own notes; empty means `.data` in this project.
  FRIDAY_DATA_DIR: z.string().default(''),
  FRIDAY_MEMORY: z.enum(['local', 'postgres']).default('local'),
  // Web pages allowed to talk to the orchestrator, separated by commas.
  FRIDAY_ALLOWED_ORIGINS: z.string().default('http://localhost:5174,http://127.0.0.1:5174'),
  FRIDAY_CITY: z.string().default(''),
  // Folders separated by semicolons.
  FRIDAY_FOLDERS: z.string().default(''),
  FRIDAY_PROJECTS: z.string().default(''),
  CALENDAR_ICS_URLS: z.string().default(''),
  EMAIL_IMAP_HOST: z.string().default(''),
  EMAIL_IMAP_PORT: z.coerce.number().int().positive().default(993),
  EMAIL_USER: z.string().default(''),
  EMAIL_PASSWORD: z.string().default(''),
  TAVILY_API_KEY: z.string().default(''),
  FRIDAY_IMAGE_MODEL: z.string().default('gpt-image-1'),
  FRIDAY_PHONE_PORT: z.coerce.number().int().positive().default(8788),

  PICOVOICE_ACCESS_KEY: z.string().default(''),
  PORCUPINE_KEYWORD: z.string().default('jarvis'),

  DATABASE_URL: z.string().default('postgres://friday:friday@localhost:5432/friday'),
  PGVECTOR_DIM: z.coerce.number().int().positive().default(1024),

  ORCHESTRATOR_HOST: z.string().default('127.0.0.1'),
  ORCHESTRATOR_PORT: z.coerce.number().int().positive().default(8787),

  FRIDAY_PREFERRED_DISPLAY: z.enum(['primary', 'secondary']).default('secondary'),
  FRIDAY_FULLSCREEN: z
    .union([z.boolean(), z.string()])
    .default(true)
    .transform((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v)),
  FRIDAY_DEV_TOOLS: z
    .union([z.boolean(), z.string()])
    .default(false)
    .transform((v) => (typeof v === 'string' ? v.toLowerCase() === 'true' : v)),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type Config = z.infer<typeof schema>;

let cached: Config | null = null;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (cached) return cached;
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i: { path: PropertyKey[]; message: string }) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  cached = parsed.data;
  return cached;
}

export function resetConfigForTest(): void {
  cached = null;
}
