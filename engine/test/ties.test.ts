import { describe, expect, it } from "vitest";
import type { Graph } from "../../shared/graph-format.ts";
import { searchFair, searchTotal } from "../src/search.ts";
import type { EngineVenues } from "../src/venues.ts";

/** Square 0-1-2-3-0, every road two-way with weight 10 (1 s): nodes 1 and 3 tie for everything. */
function square(): Graph {
  const edges = [[0, 1], [1, 2], [2, 3], [3, 0]];
  const out: number[][] = [[], [], [], []];
  for (const [a, b] of edges) { out[a].push(b); out[b].push(a); }
  const offset = [0], target: number[] = [];
  for (const list of out) { list.sort((a, b) => a - b); target.push(...list); offset.push(target.length); }
  const A = target.length;
  return {
    version: 1, buildId: 1, nodeCount: 4, arcCount: A, segCount: A,
    nodeX: Uint16Array.from([0, 100, 100, 0]), nodeY: Uint16Array.from([0, 0, 100, 100]),
    nodeFlags: Uint8Array.from([3, 3, 3, 3]),
    arcOffset: Uint32Array.from(offset), arcTarget: Uint32Array.from(target),
    arcWeight: new Uint16Array(A).fill(10), arcSeg: Uint32Array.from({ length: A }, (_, i) => i),
  };
}

// venue 0 sits on node 3, venue 1 on node 1: same kind, same walk, so only the id breaks the tie.
const venues: EngineVenues = {
  node: Uint32Array.from([3, 1]), walkDs: Uint32Array.from([0, 0]), cat: Uint8Array.from([0, 0]),
  meta: [],
};
const sources = [[{ node: 0, offsetDs: 0 }], [{ node: 2, offsetDs: 0 }]];

describe("tie-breaks", () => {
  const g = square();
  it("fair: meet goes to the lowest node id, venue to the lowest venue id", () => {
    const r = searchFair(g, venues, sources, { venueSlackDs: 3000, baseline: true });
    expect(r.meet).toEqual({ node: 1, maxDs: 10, sumDs: 20 });
    expect(r.venue?.id).toBe(0);
    expect(r.alternatives.map((a) => a.id)).toEqual([1]);
    expect(r.spotNode).toBe(3);
    expect(r.trips.map((t) => t.timeDs)).toEqual([10, 10]);
  });
  it("total: same tie-breaks", () => {
    const r = searchTotal(g, venues, sources, { baseline: true });
    expect(r.meet).toEqual({ node: 1, maxDs: 10, sumDs: 20 });
    expect(r.venue?.id).toBe(0);
  });
  it("one friend: the meeting point is the friend's own node", () => {
    const r = searchFair(g, venues, [[{ node: 2, offsetDs: 0 }]], { venueSlackDs: 3000, baseline: true, catMask: 0 });
    expect(r.meet).toEqual({ node: 2, maxDs: 0, sumDs: 0 });
    expect(r.trips[0].segs.length).toBe(0);
  });
});
