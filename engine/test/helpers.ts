import { readFileSync, existsSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseGraph, parseRoads, NODE_FLAG, SEG_DIR_BIT, SEG_ID_MASK } from "../../shared/graph-format.ts";
import type { Graph, Roads } from "../../shared/graph-format.ts";
import type { Manifest, VenuesFile, VenueCategory } from "../../shared/data-files.ts";
import { VENUE_CATEGORIES } from "../../shared/data-files.ts";
import type { Seed } from "../../shared/protocol.ts";
import { toEngineVenues } from "../src/venues.ts";
import type { EngineVenues } from "../src/venues.ts";
import type { SearchOutput } from "../src/search.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
export const SYNTHETIC_DIR = join(HERE, "..", "fixtures", "synthetic");
export const REAL_CASES = join(HERE, "..", "fixtures", "real", "cases.json");
export const REAL_DATA_DIR = join(HERE, "..", "..", "web", "public", "data");

export interface Dataset {
  dir: string;
  manifest: Manifest;
  g: Graph;
  roads: Roads;
  venuesFile: VenuesFile;
  venues: EngineVenues;
}

const maybeGunzip = (b: Buffer): Buffer => (b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b);
export const toArrayBuffer = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export function loadDataset(dir: string): Dataset {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest;
  const g = parseGraph(toArrayBuffer(maybeGunzip(readFileSync(join(dir, manifest.files.graph.path)))));
  const roads = parseRoads(toArrayBuffer(maybeGunzip(readFileSync(join(dir, manifest.files.roads.path)))));
  const venuesFile = JSON.parse(maybeGunzip(readFileSync(join(dir, manifest.files.venues.path))).toString("utf8")) as VenuesFile;
  return { dir, manifest, g, roads, venuesFile, venues: toEngineVenues(venuesFile, g.nodeCount) };
}

export const hasRealData = (): boolean => existsSync(join(REAL_DATA_DIR, "manifest.json"));

export function catMaskOf(cats: readonly string[]): number {
  let m = 0;
  for (const c of cats) m |= 1 << VENUE_CATEGORIES.indexOf(c as VenueCategory);
  return m;
}

/**
 * Check every trip: its segs chain from the seed to the spot (also against the road geometry),
 * and the arc weights along it add up to timeDs minus the seed's offset. Returns an error text or null.
 */
export function checkTrips(g: Graph, roads: Roads | null, sources: Seed[][], out: SearchOutput): string | null {
  for (let i = 0; i < out.trips.length; i++) {
    const trip = out.trips[i];
    let u = out.tripSeed[i];
    const seedOff = Math.min(...sources[i].filter((s) => s.node === u).map((s) => s.offsetDs));
    if (!Number.isFinite(seedOff)) return `friend ${i}: trip starts at ${u}, which is not one of its seeds`;
    let sum = 0;
    for (const s of trip.segs) {
      let found = -1;
      for (let a = g.arcOffset[u]; a < g.arcOffset[u + 1]; a++) {
        if (g.arcSeg[a] === s && (found < 0 || g.arcWeight[a] < g.arcWeight[found])) found = a;
      }
      if (found < 0) return `friend ${i}: no arc with seg ${s} leaves node ${u}`;
      const v = g.arcTarget[found];
      if (roads) {
        const id = s & SEG_ID_MASK;
        const rev = ((s >>> 0) & SEG_DIR_BIT) !== 0;
        const p0 = roads.segPtStart[id], p1 = roads.segPtStart[id + 1] - 1;
        const a0 = rev ? p1 : p0, a1 = rev ? p0 : p1;
        const sx = roads.pts[2 * a0], sy = roads.pts[2 * a0 + 1], ex = roads.pts[2 * a1], ey = roads.pts[2 * a1 + 1];
        if (sx !== g.nodeX[u] || sy !== g.nodeY[u] || ex !== g.nodeX[v] || ey !== g.nodeY[v]) {
          return `friend ${i}: seg ${id} geometry does not join node ${u} to ${v}`;
        }
      }
      sum += g.arcWeight[found];
      u = v;
    }
    if (u !== out.spotNode) return `friend ${i}: trip ends at ${u}, spot is ${out.spotNode}`;
    if (sum !== trip.timeDs - seedOff) return `friend ${i}: weights sum to ${sum}, timeDs ${trip.timeDs} minus offset ${seedOff}`;
  }
  return null;
}

export const isMeet = (g: Graph, u: number): boolean => (g.nodeFlags[u] & NODE_FLAG.MEET) !== 0;
