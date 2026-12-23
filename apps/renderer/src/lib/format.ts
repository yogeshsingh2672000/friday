import type { Mode } from './state-store';

/** `get_current_time` -> `Get current time`, `ui_show_card` -> `Show card` */
export function toolLabel(name: string): string {
  const words = name.replace(/^ui_/, '').replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function duration(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function millis(ms: number | null): string {
  if (ms === null) return '–';
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export const gigabytes = (bytes: number): string => (bytes / 1024 ** 3).toFixed(1);

export const PROVIDER_LABELS: Record<string, string> = {
  'claude-subscription': 'Claude subscription',
  anthropic: 'Anthropic API',
  openai: 'OpenAI API',
  bedrock: 'AWS Bedrock',
};

export const MODE_LABELS: Record<Mode, string> = {
  offline: 'Reconnecting',
  idle: 'Ready',
  listening: 'Listening',
  thinking: 'Thinking',
  working: 'Using a tool',
  speaking: 'Speaking',
  error: 'Something went wrong',
};
