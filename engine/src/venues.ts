import type { Venue, VenuesFile } from "../../shared/data-files.ts";
import { VENUE_CATEGORIES } from "../../shared/data-files.ts";
import type { VenueCategory } from "../../shared/data-files.ts";

/** Venues in the shape the search wants: parallel typed arrays plus row metadata. */
export interface EngineVenues {
  node: Uint32Array;
  walkDs: Uint32Array; // walkSec * 10
  cat: Uint8Array; // index into VENUE_CATEGORIES
  meta: Venue[];
}

export function toEngineVenues(f: VenuesFile, nodeCount?: number): EngineVenues {
  const n = f.name.length;
  for (const col of [f.cat, f.x, f.y, f.node, f.walkSec, f.osm]) {
    if (col.length !== n) throw new Error("venues.json: columns have different lengths");
  }
  const node = new Uint32Array(n), walkDs = new Uint32Array(n), cat = new Uint8Array(n);
  const meta: Venue[] = new Array(n);
  for (let i = 0; i < n; i++) {
    if (!(f.cat[i] >= 0 && f.cat[i] < VENUE_CATEGORIES.length)) throw new Error(`venues.json: bad category at row ${i}`);
    if (nodeCount !== undefined && !(f.node[i] >= 0 && f.node[i] < nodeCount)) throw new Error(`venues.json: bad node at row ${i}`);
    node[i] = f.node[i];
    walkDs[i] = f.walkSec[i] * 10;
    cat[i] = f.cat[i];
    meta[i] = { id: i, name: f.name[i], cat: VENUE_CATEGORIES[f.cat[i]], x: f.x[i], y: f.y[i], node: f.node[i], walkSec: f.walkSec[i] };
  }
  return { node, walkDs, cat, meta };
}

/** Bit mask of allowed categories (bit = index into VENUE_CATEGORIES). */
export function categoryMask(cats: readonly VenueCategory[]): number {
  let m = 0;
  for (const c of cats) {
    const i = VENUE_CATEGORIES.indexOf(c);
    if (i < 0) throw new Error(`unknown venue category "${c}"`);
    m |= 1 << i;
  }
  return m;
}
