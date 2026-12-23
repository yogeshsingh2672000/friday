import type { Config } from '@friday/shared';
import { ClaudeClient } from './claude-client.js';
import { ClaudeCliClient } from './claude-cli-client.js';
import { OpenAIClient } from './openai-client.js';
import type { LLMProvider } from './provider.js';

/** Env vars the selected provider needs but which are empty. */
export function missingProviderEnv(cfg: Config): string[] {
  const required: Record<Config['FRIDAY_LLM_PROVIDER'], Array<keyof Config>> = {
    'claude-subscription': [],
    anthropic: ['ANTHROPIC_API_KEY'],
    openai: ['OPENAI_API_KEY'],
    bedrock: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'],
  };
  return required[cfg.FRIDAY_LLM_PROVIDER].filter((k) => !cfg[k]);
}

export function createLLMProvider(cfg: Config): LLMProvider {
  const maxTokens = cfg.FRIDAY_MAX_TOKENS;
  switch (cfg.FRIDAY_LLM_PROVIDER) {
    case 'claude-subscription':
      return new ClaudeCliClient({ cliPath: cfg.CLAUDE_CLI_PATH, model: cfg.CLAUDE_CLI_MODEL });
    case 'anthropic':
      return new ClaudeClient({
        transport: 'anthropic',
        apiKey: cfg.ANTHROPIC_API_KEY,
        defaultModel: cfg.ANTHROPIC_MODEL,
        maxTokens,
      });
    case 'openai':
      return new OpenAIClient({
        apiKey: cfg.OPENAI_API_KEY,
        defaultModel: cfg.OPENAI_MODEL,
        maxTokens,
      });
    case 'bedrock':
      return new ClaudeClient({
        transport: 'bedrock',
        region: cfg.AWS_REGION,
        accessKeyId: cfg.AWS_ACCESS_KEY_ID,
        secretAccessKey: cfg.AWS_SECRET_ACCESS_KEY,
        sessionToken: cfg.AWS_SESSION_TOKEN,
        defaultModel: cfg.BEDROCK_MODEL_ID,
        maxTokens,
      });
  }
}
