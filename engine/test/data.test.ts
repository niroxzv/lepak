import { describe, expect, it } from "vitest";
import { NODE_FLAG } from "../../shared/graph-format.ts";
import { buildSnapIndex, snapNearest } from "../src/snap.ts";
import { categoryMask, toEngineVenues } from "../src/venues.ts";
import { SYNTHETIC_DIR, loadDataset } from "./helpers.ts";

const ds = loadDataset(SYNTHETIC_DIR);
const { g } = ds;

describe("synthetic fixture parses", () => {
  it("matches the manifest counts and invariants", () => {
    expect(g.nodeCount).toBe(ds.manifest.counts.nodes);
    expect(g.arcCount).toBe(ds.manifest.counts.arcs);
    expect(g.segCount).toBe(ds.manifest.counts.segs);
    expect(ds.roads.segCount).toBe(g.segCount);
    expect(g.buildId).toBe(ds.manifest.buildId);
    expect(ds.venuesFile.buildId).toBe(g.buildId);
    expect(g.nodeCount).toBeGreaterThan(3000);
    for (let a = 0; a < g.arcCount; a++) expect(g.arcWeight[a]).toBeGreaterThanOrEqual(1);
  });

  it("builds engine venues", () => {
    expect(ds.venues.node.length).toBe(ds.venuesFile.name.length);
    expect(ds.venues.walkDs[3]).toBe(ds.venuesFile.walkSec[3] * 10);
    expect(ds.venues.meta[3].cat).toBe(["mall", "hawker", "food_court", "cafe"][ds.venuesFile.cat[3]]);
    expect(categoryMask(["mall", "cafe"])).toBe(0b1001);
    expect(() => categoryMask(["zoo" as never])).toThrow();
    expect(() => toEngineVenues({ ...ds.venuesFile, x: [] })).toThrow();
  });
});

describe("snap", () => {
  const idx = buildSnapIndex(g);
  const snapNodes: number[] = [];
  for (let u = 0; u < g.nodeCount; u++) if (g.nodeFlags[u] & NODE_FLAG.SNAP) snapNodes.push(u);

  function brute(x: number, y: number, maxM: number): number | null {
    let best = -1, bd = Infinity;
    for (const u of snapNodes) {
      const d2 = (g.nodeX[u] - x) ** 2 + (g.nodeY[u] - y) ** 2;
      if (d2 < bd) { bd = d2; best = u; }
    }
    return Math.sqrt(bd) <= maxM ? best : null;
  }

  it("agrees with brute force on random points (incl. outside the grid)", () => {
    let seed = 99;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    let hits = 0;
    for (let t = 0; t < 400; t++) {
      const x = rnd() * 60000 - 2000, y = rnd() * 40000 - 2000;
      const maxM = [300, 1500, 5000][t % 3];
      const got = snapNearest(g, idx, x, y, maxM);
      expect(got?.node ?? null).toBe(brute(x, y, maxM));
      if (got) {
        hits++;
        expect(g.nodeFlags[got.node] & NODE_FLAG.SNAP).toBeTruthy();
        expect(got.distM).toBeCloseTo(Math.hypot(g.nodeX[got.node] - x, g.nodeY[got.node] - y), 6);
      }
    }
    expect(hits).toBeGreaterThan(50);
  });

  it("returns null far from any road and finds a node standing on it", () => {
    expect(snapNearest(g, idx, -20000, -20000, 1500)).toBeNull();
    const u = snapNodes[10];
    expect(snapNearest(g, idx, g.nodeX[u], g.nodeY[u])?.node).toBe(u);
  });
});
