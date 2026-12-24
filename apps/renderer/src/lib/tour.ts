import type { TourStop } from '@friday/shared';
import { moveMap } from './map-bus';
import { useFridayStore } from './state-store';

/** Time for the camera to get going before the words begin. */
const FLY_MS = 1600;
const PAUSE_MS = 900;

interface Voice {
  /** Speak and call `done` once it can no longer be heard. */
  speak: (text: string, done: () => void) => void;
  silence: () => void;
  /** The tour was paused at a stop, or is not paused any more. */
  paused: (at: string | null) => void;
}

/** Walks through the stops: fly there, say the words, go on. Runs without the model. */
export class Tour {
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Changes whenever the tour is paused or moved on, so late endings are ignored. */
  private step = 0;

  constructor(private readonly voice: Voice) {}

  private get state() {
    return useFridayStore.getState().tour;
  }

  private set(change: Partial<NonNullable<ReturnType<typeof useFridayStore.getState>['tour']>>): void {
    const tour = this.state;
    if (tour) useFridayStore.getState().patch({ tour: { ...tour, ...change } });
  }

  /** Waits until Friday has finished talking; see `idle`. */
  prepare(stops: TourStop[]): void {
    this.stop();
    useFridayStore.getState().patch({ tour: { stops, at: 0, state: 'waiting' } });
  }

  idle(): void {
    if (this.state?.state === 'waiting') this.play();
  }

  resume(): void {
    if (this.state?.state === 'paused') this.set({ state: 'waiting' });
  }

  /** From a button, so there is nothing to wait for. */
  playNow(): void {
    if (this.state && this.state.state !== 'playing') this.play();
  }

  pause(): void {
    if (this.state?.state !== 'playing') return;
    this.cancel();
    this.set({ state: 'paused' });
    this.voice.paused(this.state!.stops[this.state!.at].name);
    this.voice.silence();
  }

  go(by: number): void {
    const tour = this.state;
    if (!tour) return;
    this.cancel();
    this.voice.silence();
    this.set({ at: Math.max(0, Math.min(tour.stops.length - 1, tour.at + by)) });
    this.play();
  }

  stop(): void {
    this.cancel();
    if (!this.state) return;
    const speaking = this.state.state === 'playing';
    this.voice.paused(null);
    useFridayStore.getState().patch({ tour: null });
    if (speaking) this.voice.silence();
  }

  private cancel(): void {
    this.step++;
    clearTimeout(this.timer);
  }

  private play(): void {
    const tour = this.state;
    if (!tour) return;
    this.cancel();
    const step = this.step;
    this.set({ state: 'playing' });
    this.voice.paused(null);
    const { name, lat, lon, say } = tour.stops[tour.at];
    moveMap({ action: 'go', name, lat, lon });
    this.timer = setTimeout(() => {
      this.voice.speak(say, () => {
        if (step !== this.step) return;
        this.timer = setTimeout(() => {
          if (tour.at + 1 < tour.stops.length) {
            this.set({ at: tour.at + 1 });
            this.play();
            return;
          }
          this.stop();
          moveMap({ action: 'overview' });
        }, PAUSE_MS);
      });
    }, FLY_MS);
  }
}
