// `pnpm dev` entry: choose the LLM provider, then start every dev server.
// Skip the question with `pnpm dev --llm=<id>` or FRIDAY_LLM_PROVIDER in the shell.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = join(root, '.env');
const env = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
const setting = (name) =>
  process.env[name] ??
  new RegExp(`^${name}=(.*)$`, 'm').exec(env)?.[1].trim().replace(/^(["'])(.*)\1$/, '$2');

const PROVIDERS = [
  { id: 'claude-subscription', label: 'Claude subscription (your Claude Code login)' },
  { id: 'anthropic', label: 'Anthropic API', key: 'ANTHROPIC_API_KEY' },
  { id: 'openai', label: 'OpenAI API', key: 'OPENAI_API_KEY' },
  { id: 'bedrock', label: 'AWS Bedrock', key: 'AWS_ACCESS_KEY_ID' },
];
const find = (id) => PROVIDERS.find((p) => p.id === id);
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const requested =
  process.argv.find((a) => a.startsWith('--llm='))?.slice('--llm='.length) ??
  process.env.FRIDAY_LLM_PROVIDER;
if (requested && !find(requested)) {
  fail(`Unknown LLM provider "${requested}". Use one of: ${PROVIDERS.map((p) => p.id).join(', ')}`);
}

let choice = find(requested);
if (!choice) {
  const fallback = find(setting('FRIDAY_LLM_PROVIDER')) ?? PROVIDERS[0];
  if (process.stdin.isTTY) choice = await ask(fallback);
  else choice = fallback;
}
if (choice.key && !setting(choice.key)) {
  fail(`${choice.label} needs ${choice.key}. Add it to .env and run this again.`);
}
console.log(`LLM provider: ${choice.label}\n`);

const turbo = createRequire(import.meta.url).resolve('turbo/bin/turbo');
const child = spawn(
  process.execPath,
  [turbo, 'run', 'dev', '--parallel', '--concurrency=20'],
  { cwd: root, stdio: 'inherit', env: { ...process.env, FRIDAY_LLM_PROVIDER: choice.id } },
);
// Ctrl+C reaches turbo directly; stay alive until it has shut everything down.
process.on('SIGINT', () => {});
process.on('SIGTERM', () => child.kill('SIGTERM'));
child.on('exit', (code) => process.exit(code ?? 0));

async function ask(fallback) {
  console.log('\nWhich LLM should Friday use?\n');
  PROVIDERS.forEach((p, i) => {
    const note = p.key && !setting(p.key) ? `  (needs ${p.key} in .env)` : '';
    console.log(`  ${i + 1}) ${p.label}${note}`);
  });
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on('SIGINT', () => process.exit(130));
  try {
    while (true) {
      const answer = (await rl.question(`\nChoose 1-${PROVIDERS.length} [${PROVIDERS.indexOf(fallback) + 1}]: `)).trim();
      const picked = answer === '' ? fallback : (PROVIDERS[Number(answer) - 1] ?? find(answer));
      if (picked) return picked;
      console.log('Please enter one of the numbers above.');
    }
  } finally {
    rl.close();
  }
}
