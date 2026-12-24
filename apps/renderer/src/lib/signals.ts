/**
 * Fast-changing audio values, read once per frame by the hologram. They live
 * outside React and the store so 50 updates a second never cause a render.
 */
export const BANDS = 24;
const SAMPLE_RATE = 16000;

export const signals = {
  micLevel: 0,
  /** Level of server-streamed audio; browser speech uses `voiceLevel()` instead. */
  playbackLevel: 0,
  micBands: new Float32Array(BANDS),
  speaking: false,
  /** The map's camera is flying, so the hologram leaves it the graphics chip. */
  mapMoving: false,
  lastWordAt: 0,
  /** Counts spoken words; the hologram sends out a wave for each new one. */
  words: 0,
};

const coefficients = Array.from({ length: BANDS }, (_, i) => {
  const hz = 120 * Math.pow(4200 / 120, i / (BANDS - 1));
  return 2 * Math.cos((2 * Math.PI * hz) / SAMPLE_RATE);
});

/** Goertzel filter per band: cheap enough to run on every 20 ms mic frame. */
export function pushMicFrame(frame: Int16Array, level: number): void {
  signals.micLevel = level;
  for (let b = 0; b < BANDS; b++) {
    const c = coefficients[b];
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < frame.length; i++) {
      const s0 = frame[i] / 32768 + c * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    const power = Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2);
    const magnitude = Math.min(1, (Math.sqrt(power) / frame.length) * 14);
    signals.micBands[b] = Math.max(magnitude, signals.micBands[b] * 0.8);
  }
}

export function clearMic(): void {
  signals.micLevel = 0;
  signals.micBands.fill(0);
}

export function markWord(): void {
  signals.lastWordAt = performance.now();
  signals.words++;
}

/**
 * Loudness of Friday's voice, 0..1. The browser gives no access to speech
 * audio, so this follows its word-boundary events, with a soft syllable rhythm
 * for voices that do not send any.
 */
export function voiceLevel(now: number): number {
  if (signals.playbackLevel > 0.005) return Math.min(1, signals.playbackLevel * 3.5);
  if (!signals.speaking) return 0;
  const sinceWord = now - signals.lastWordAt;
  if (sinceWord < 700) return 0.18 + 0.72 * Math.exp(-sinceWord / 170);
  return 0.3 + 0.2 * Math.sin(now / 38) * Math.sin(now / 170);
}
