import type { MapCommand } from '@friday/shared';

export type MapMove = Exclude<MapCommand, { action: 'tour' | 'pause_tour' | 'continue_tour' | 'stop_tour' }> | { action: 'days'; places: number[] };

let listener: ((move: MapMove) => void) | null = null;
let waiting: MapMove | null = null;

/** Tell the map on screen to move. A map that is still loading gets the latest move when it is ready. */
export function moveMap(move: MapMove): void {
  if (listener) listener(move);
  else waiting = move;
}

export function onMapMove(fn: (move: MapMove) => void): () => void {
  listener = fn;
  if (waiting) fn(waiting);
  waiting = null;
  return () => {
    if (listener === fn) listener = null;
  };
}

export const forgetMapMoves = (): void => void (waiting = null);
