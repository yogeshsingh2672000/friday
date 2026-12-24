/**
 * `pnpm check:voice`: speaks one sentence with the configured voice, plays the
 * audio back into speech-to-text, and prints how long each part took.
 */
import { loadConfig } from '@friday/shared';
import { createVoice } from './voice.js';

const SENTENCE = 'Hello, I am Friday. What can I do for you today?';
const FRAME = 320;

const print = (label: string, value: string) =>
  process.stdout.write(`${label.padEnd(34)}${value}\n`);
const ms = (from: number) => `${Math.round(performance.now() - from)} ms`;

function to16k(pcm: Int16Array, rate: number): Int16Array {
  const step = rate / 16000;
  const out = new Int16Array(Math.floor(pcm.length / step));
  for (let i = 0; i < out.length; i++) out[i] = pcm[Math.floor(i * step)] ?? 0;
  return out;
}

async function main() {
  const cfg = loadConfig();
  const voice = createVoice({ ...cfg, FRIDAY_DISABLE_TTS: false });
  if (!cfg.SARVAM_API_KEY) throw new Error('SARVAM_API_KEY is empty in .env.');
  if (!voice.createTts) return;

  const tts = voice.createTts();
  const chunks: Int16Array[] = [];
  let failure: Error | null = null;
  let firstAudioAt = 0;
  tts.on((ev) => {
    if (ev.type === 'error') failure = ev.error;
    if (ev.type !== 'audio') return;
    firstAudioAt ||= performance.now();
    chunks.push(ev.pcm);
  });
  let from = performance.now();
  await tts.open().catch((err) => {
    throw failure ?? err;
  });
  print('Speaking: connect', `${ms(from)}  (done before the reply, so not felt)`);
  from = performance.now();
  tts.feedSentenceAware(SENTENCE);
  await tts.finish();
  if (failure) throw failure;
  if (!firstAudioAt) throw new Error('No audio came back.');
  print('Speaking: text to first sound', `${Math.round(firstAudioAt - from)} ms`);
  const all = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
  chunks.reduce((at, c) => (all.set(c, at), at + c.length), 0);
  print('Speaking: audio received', `${(all.length / tts.pcmSampleRate).toFixed(1)} s`);

  const stt = voice.createStt();
  let heard = '';
  let firstWordAt = 0;
  let ended = () => {};
  const end = new Promise<void>((resolve) => (ended = resolve));
  stt.on((ev) => {
    if (ev.type === 'error') failure = ev.error;
    if (ev.type === 'transcript') {
      firstWordAt ||= performance.now();
      if (ev.segment.isFinal) heard = `${heard} ${ev.segment.text}`.trim();
    }
    if (ev.type === 'error' || ev.type === 'utterance_end') ended();
  });
  from = performance.now();
  await stt.open().catch((err) => {
    throw failure ?? err;
  });
  print('Listening: connect', ms(from));

  const speech = to16k(all, tts.pcmSampleRate);
  let lastLoud = speech.length - 1;
  while (lastLoud > 0 && Math.abs(speech[lastLoud]!) < 300) lastLoud--;
  const startedAt = performance.now();
  const spokenUntil = startedAt + lastLoud / 16;
  let at = 0;
  const timer = setInterval(() => {
    // Real-time pace, then silence so that the end of speech can be detected.
    while (at < ((performance.now() - startedAt) / 1000) * 16000) {
      const frame = new Int16Array(FRAME);
      frame.set(speech.subarray(at, at + FRAME));
      stt.send(frame);
      at += FRAME;
    }
  }, 20);
  const limit = setTimeout(ended, lastLoud / 16 + 8000);
  await end;
  clearInterval(timer);
  clearTimeout(limit);
  await stt.close();
  if (failure) throw failure;
  print('Listening: first words after', `${Math.round(firstWordAt - startedAt)} ms of speech`);
  print('Listening: end of speech to text', `${ms(spokenUntil)}  (includes the pause that ends a turn)`);
  print('Said', SENTENCE);
  print('Heard', heard || '(nothing)');
}

main().then(
  () => process.exit(0),
  (err: Error) => {
    process.stderr.write(`Voice check failed: ${err.message}\n`);
    process.exit(1);
  },
);
