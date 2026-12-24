/** 20 ms frames. */
const KEEP = 40;
const HISTORY = 150;
/** Friday's voice needs this long to fade from the room once it is paused. */
const FADE = 7;
const LISTEN = 15;
const NEEDED = 8;
const MAX_TRIES = 3;
const QUIET = 0.02;

interface Options {
  isAudible: () => boolean;
  hold: (on: boolean) => void;
}

/**
 * Notices the user talking over Friday. The microphone also hears Friday, and
 * echo cancellation does not cover the browser's own voice. So a loud moment
 * only pauses Friday: if the talking goes on in the silence it is the user,
 * otherwise it was the echo and Friday carries on.
 */
export class InterruptionDetector {
  private frames: Int16Array[] = [];
  private levels: number[] = [];
  private checking = -1;
  private loud = 0;
  private tries = 0;
  private strictness = 1;

  constructor(private readonly opts: Options) {}

  reset(): void {
    if (this.checking >= 0) this.opts.hold(false);
    this.frames = [];
    this.levels = [];
    this.checking = -1;
    this.tries = 0;
    this.strictness = 1;
  }

  /** The start of what the user said once it is certain that they are talking. */
  process(frame: Int16Array, level: number): Int16Array[] | null {
    this.frames.push(frame);
    if (this.frames.length > KEEP) this.frames.shift();
    const before = this.levels;
    const quiet = Math.max(QUIET, 3 * rank(before, 0.1));

    if (this.checking >= 0) {
      this.checking++;
      if (this.checking > FADE && level > quiet) this.loud++;
      if (this.loud >= NEEDED) return this.take();
      if (this.checking >= FADE + LISTEN) {
        this.checking = -1;
        this.strictness *= 1.6;
        this.opts.hold(false);
      }
      return null;
    }

    this.levels.push(level);
    if (this.levels.length > HISTORY) this.levels.shift();
    if (this.levels.length < 12) return null;
    if (this.opts.isAudible()) {
      if (this.tries >= MAX_TRIES) return null;
      const echo = rank(before.slice(0, -10), 0.85);
      const limit = Math.max(0.03, echo * 1.5) * this.strictness;
      if (this.levels.slice(-10).filter((l) => l > limit).length < 6) return null;
      this.checking = 0;
      this.loud = 0;
      this.tries++;
      this.opts.hold(true);
      return null;
    }
    return this.levels.slice(-20).filter((l) => l > quiet * 1.2).length >= 14 ? this.take() : null;
  }

  private take(): Int16Array[] {
    const said = this.frames;
    this.reset();
    return said;
  }
}

function rank(values: number[], share: number): number {
  if (values.length === 0) return 0;
  return [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))]!;
}
