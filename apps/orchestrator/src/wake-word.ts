import { getLogger } from '@friday/shared';

const log = getLogger('orchestrator:wake');
const MODEL = 'onnx-community/whisper-tiny.en';

/** "Friday", "Hey Friday" and the ways short clips of it get written down. */
const NAME = /^\W*(?:(?:hey|hi|hello|ok|okay|a|yo)\W+)?(?:friday|fri day|fry ?day|fridays|frida|fraidy)\b/i;

export const startsWithName = (text: string): boolean => NAME.test(text);

/** Removes "Hey Friday," from the front of a request, unless that was all of it. */
export function withoutName(text: string): string {
  const rest = text.replace(NAME, '').replace(/^[\s,.!?:;-]+/, '');
  return rest.length > 1 ? rest : text;
}

/**
 * Listens for "Friday" on this computer. The page sends the first second or so
 * of each thing it hears; the sound is checked in memory and then dropped.
 */
export class WakeWordDetector {
  private loading: Promise<(audio: Float32Array) => Promise<string>> | null = null;
  private busy = false;

  constructor(private readonly modelDir: string) {}

  /** Loads the model; the first time ever it is downloaded (about 40 MB). */
  async warm(): Promise<void> {
    await this.model();
  }

  async heard(pcm: Int16Array): Promise<boolean> {
    // Checking takes under a second; what overlaps is almost always chatter.
    if (this.busy || pcm.length < 3200 || pcm.length > 16_000 * 4) return false;
    this.busy = true;
    try {
      const run = await this.model();
      const audio = Float32Array.from(pcm, (s) => s / 32768);
      return startsWithName(await run(audio));
    } catch (err) {
      log.warn(`wake word check failed: ${(err as Error).message}`);
      return false;
    } finally {
      this.busy = false;
    }
  }

  private model() {
    this.loading ??= this.load().catch((err) => {
      this.loading = null;
      throw err;
    });
    return this.loading;
  }

  private async load() {
    const { env, pipeline } = await import('@huggingface/transformers');
    env.cacheDir = this.modelDir;
    const run = await pipeline('automatic-speech-recognition', MODEL, { dtype: 'q8' });
    return async (audio: Float32Array) => {
      const out = await run(audio, { max_new_tokens: 16 });
      return (Array.isArray(out) ? out[0]?.text : out.text) ?? '';
    };
  }
}
