// The one stone behind every page. A page marks where it sits; the canvas glides it there.
export interface Scene {
  rings: number;
  /** Ring to light up, or -1. */
  active: number;
  drifts: { radius: number; on: boolean }[];
  /** 1 is its resting speed. Higher means Tacit is working. */
  pace: number;
}
type Place = { el: HTMLElement; scene: Scene };

export const stone: { place: Place | null; time: number } = { place: null, time: 0 };

export function placeStone(el: HTMLElement, scene: Scene) { stone.place = { el, scene }; }
export function liftStone(el: HTMLElement) { if (stone.place?.el === el) stone.place = null; }
