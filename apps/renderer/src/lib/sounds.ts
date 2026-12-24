import { useFridayStore } from './state-store';

type Cue = 'wake' | 'sent' | 'reply' | 'stop' | 'error' | 'alert';

/** [start Hz, end Hz, delay s, length s] for each soft tone in a cue. */
const CUES: Record<Cue, Array<[number, number, number, number]>> = {
  wake: [[520, 780, 0, 0.12], [1040, 1170, 0.09, 0.2]],
  sent: [[660, 880, 0, 0.09]],
  reply: [[880, 880, 0, 0.16], [1320, 1320, 0.05, 0.22]],
  stop: [[620, 310, 0, 0.16]],
  alert: [[784, 784, 0, 0.2], [1047, 1047, 0.14, 0.2], [1319, 1319, 0.28, 0.4]],
  error: [[240, 180, 0, 0.18], [200, 140, 0.16, 0.26]],
};

let ctx: AudioContext | null = null;

export function playCue(cue: Cue): void {
  // Browsers block audio until the page has been clicked or typed in.
  if (!useFridayStore.getState().settings.sounds || !navigator.userActivation?.hasBeenActive) return;
  ctx ??= new AudioContext();
  void ctx.resume();
  for (const [from, to, delay, length] of CUES[cue]) {
    const start = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = cue === 'error' ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(from, start);
    osc.frequency.exponentialRampToValueAtTime(to, start + length);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.05, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + length + 0.02);
  }
}
