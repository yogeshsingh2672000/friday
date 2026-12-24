import { useFridayStore } from './state-store';

export type Ambience = 'off' | 'rain' | 'ocean' | 'wind' | 'brown_noise' | 'white_noise';
export const AMBIENCE_LABELS: Record<Ambience, string> = {
  off: 'No sound', rain: 'Rain', ocean: 'Ocean', wind: 'Wind', brown_noise: 'Brown noise', white_noise: 'White noise',
};
const LEVEL: Record<Exclude<Ambience, 'off'>, number> = { rain: 0.16, ocean: 0.4, wind: 0.32, brown_noise: 0.32, white_noise: 0.05 };
const FADE = 1.5;

let ctx: AudioContext | null = null;
let playing: { gain: GainNode; stop: () => void } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Ten seconds of noise, looped. Brown noise is the running sum of white noise. */
function noise(audio: AudioContext, brown: boolean): AudioBufferSourceNode {
  const buffer = audio.createBuffer(2, audio.sampleRate * 10, audio.sampleRate);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1;
      sum = (sum + 0.02 * white) / 1.02;
      data[i] = brown ? sum * 3.5 : white;
    }
    // Blend the end into the beginning, so the loop has no click.
    const blend = audio.sampleRate / 4;
    for (let i = 0; i < blend; i++) {
      const at = data.length - blend + i;
      data[at] = data[at] * (1 - i / blend) + data[i] * (i / blend);
    }
  }
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.loopStart = 0.25;
  return source;
}

/** Calm sounds made in the browser; nothing is downloaded. */
export function playAmbience(sound: Ambience, minutes?: number): void {
  clearTimeout(timer);
  if (playing && ctx) {
    const old = playing;
    old.gain.gain.setTargetAtTime(0, ctx.currentTime, FADE / 4);
    setTimeout(old.stop, FADE * 1000);
    playing = null;
  }
  useFridayStore.getState().patch({ ambience: sound });
  if (sound === 'off') return;
  ctx ??= new AudioContext();
  void ctx.resume();
  const source = noise(ctx, sound !== 'rain' && sound !== 'white_noise');
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  gain.gain.value = 0;
  gain.gain.setTargetAtTime(LEVEL[sound], ctx.currentTime, FADE / 2);
  const swell = ctx.createGain();
  const lfo = ctx.createOscillator();
  const depth = ctx.createGain();
  filter.type = sound === 'rain' ? 'highpass' : 'lowpass';
  filter.frequency.value = { rain: 900, ocean: 700, wind: 480, brown_noise: 6000, white_noise: 12_000 }[sound];
  const waves = sound === 'ocean' || sound === 'wind';
  lfo.frequency.value = sound === 'ocean' ? 0.09 : 0.16;
  depth.gain.value = waves ? 0.42 : 0;
  swell.gain.value = waves ? 0.55 : 1;
  lfo.connect(depth).connect(swell.gain);
  source.connect(filter).connect(swell).connect(gain).connect(ctx.destination);
  source.start(0, 0.25);
  lfo.start();
  playing = {
    gain,
    stop: () => {
      source.stop();
      lfo.stop();
      gain.disconnect();
    },
  };
  if (minutes) timer = setTimeout(() => playAmbience('off'), minutes * 60_000);
}
