import type { PlacesFile } from "@shared/data-files.ts";

/** Nearest named area (any kind) to a grid point, for headlines and pick-on-map labels. */
export function nearestPlace(places: PlacesFile, x: number, y: number): { name: string; index: number; distM: number } | null {
  let best = -1;
  let bd = Infinity;
  for (let i = 0; i < places.name.length; i++) {
    const dx = places.x[i]! - x;
    const dy = places.y[i]! - y;
    const d = dx * dx + dy * dy;
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best < 0 ? null : { name: places.name[best]!, index: best, distM: Math.sqrt(bd) };
}
