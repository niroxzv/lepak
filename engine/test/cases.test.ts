import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Seed } from "../../shared/protocol.ts";
import { searchFair, searchTotal } from "../src/search.ts";
import type { SearchOutput } from "../src/search.ts";
import { REAL_CASES, REAL_DATA_DIR, SYNTHETIC_DIR, catMaskOf, checkTrips, hasRealData, loadDataset } from "./helpers.ts";
import type { Dataset } from "./helpers.ts";

/** cases.json entry as written by engine/reference (see make_synthetic.py for the layout). */
type Result = [number, number, number, number | null, number[], number, number[], [number, number] | null];
interface Case {
  k: number;
  src: [number, number][][];
  cats: string[];
  slack: number;
  fair: Result;
  total: Result;
}

function check(ds: Dataset, c: Case, rule: "fair" | "total", idx: number): void {
  const sources: Seed[][] = c.src.map((seeds) => seeds.map(([node, offsetDs]) => ({ node, offsetDs })));
  const catMask = catMaskOf(c.cats);
  const out: SearchOutput = rule === "fair"
    ? searchFair(ds.g, ds.venues, sources, { venueSlackDs: c.slack, baseline: true, catMask })
    : searchTotal(ds.g, ds.venues, sources, { baseline: true, catMask });
  const [meetNode, meetMax, meetSum, venueId, alts, spotNode, tripTimes, vStats] = c[rule];
  const tag = `case ${idx} ${rule} k=${c.k}`;

  expect(out.meet.node, `${tag} meet.node`).toBe(meetNode);
  expect(out.meet.maxDs, `${tag} meet.maxDs`).toBe(meetMax);
  expect(out.meet.sumDs, `${tag} meet.sumDs`).toBe(meetSum);
  expect(out.venue?.id ?? null, `${tag} venue.id`).toBe(venueId);
  expect(out.alternatives.map((a) => a.id), `${tag} alternatives`).toEqual(alts);
  expect(out.spotNode, `${tag} spot`).toBe(spotNode);
  expect(out.trips.map((t) => t.timeDs), `${tag} trip times`).toEqual(tripTimes);
  if (vStats) expect([out.venue!.maxDs, out.venue!.sumDs], `${tag} venue max/sum`).toEqual(vStats);

  expect(checkTrips(ds.g, ds.roads, sources, out), `${tag} trips`).toBeNull();

  // Events: counters never go back; fair settles in non-decreasing distance order overall,
  // total does so within each friend (friends come one after another).
  const { events, eventDs } = out;
  expect(events.count).toBe(eventDs.length);
  let bad = "";
  for (let j = 1; j < events.count && !bad; j++) {
    if (events.checked[j] < events.checked[j - 1]) bad = `checked decreases at event ${j}`;
    const sameRun = rule === "fair" || events.friend[j] === events.friend[j - 1];
    if (sameRun && eventDs[j] < eventDs[j - 1]) bad = `event distance decreases at event ${j}`;
    if (rule === "total" && events.friend[j] < events.friend[j - 1]) bad = `friends out of order at event ${j}`;
  }
  expect(bad, `${tag} events`).toBe("");
  if (events.count) expect(events.checked[events.count - 1]).toBeLessThanOrEqual(out.checked);

  expect(out.baselineChecked).not.toBeNull();
  if (rule === "fair") expect(out.checked, `${tag} checked <= baseline`).toBeLessThanOrEqual(out.baselineChecked!);
  else expect(out.baselineChecked).toBe(out.checked);
}

function runAll(ds: Dataset, cases: Case[]): void {
  cases.forEach((c, i) => {
    check(ds, c, "fair", i);
    check(ds, c, "total", i);
  });
}

describe("synthetic reference cases (exact match with networkx)", () => {
  const ds = loadDataset(SYNTHETIC_DIR);
  const cases = (JSON.parse(readFileSync(`${SYNTHETIC_DIR}/cases.json`, "utf8")) as { cases: Case[] }).cases;

  it("has the expected mix of cases", () => {
    expect(cases.length).toBe(300);
    expect(new Set(cases.map((c) => c.k))).toEqual(new Set([1, 2, 3, 4, 5, 6]));
    expect(cases.some((c) => c.src.some((s) => s.length > 1))).toBe(true); // multi-seed friends
    expect(cases.some((c) => c.fair[3] === null)).toBe(true); // no venue found
    expect(cases.some((c) => c.fair[4].length === 3)).toBe(true); // full alternatives list
  });

  it("fair and total match on all 300 cases", () => runAll(ds, cases));

  it("fair with no venue categories returns the junction", () => {
    const out = searchFair(ds.g, ds.venues, [[{ node: 5, offsetDs: 0 }], [{ node: 900, offsetDs: 0 }]], { venueSlackDs: 3000, baseline: false, catMask: 0 });
    expect(out.venue).toBeNull();
    expect(out.spotNode).toBe(out.meet.node);
    expect(out.baselineChecked).toBeNull();
  });

  it("rejects bad sources", () => {
    const s = (n: number) => [{ node: n, offsetDs: 0 }];
    expect(() => searchFair(ds.g, ds.venues, [], { venueSlackDs: 3000, baseline: false })).toThrow();
    expect(() => searchFair(ds.g, ds.venues, [s(0), s(1), s(2), s(3), s(4), s(5), s(6)], { venueSlackDs: 3000, baseline: false })).toThrow();
    expect(() => searchTotal(ds.g, ds.venues, [s(ds.g.nodeCount)], { baseline: false })).toThrow();
    expect(() => searchTotal(ds.g, ds.venues, [[]], { baseline: false })).toThrow();
  });
});

describe.skipIf(!hasRealData() || !existsSync(REAL_CASES))("real-graph reference cases", () => {
  it("fair and total match on all real cases", () => {
    const ds = loadDataset(REAL_DATA_DIR);
    const cases = (JSON.parse(readFileSync(REAL_CASES, "utf8")) as { cases: Case[] }).cases;
    expect(cases.length).toBeGreaterThanOrEqual(1);
    runAll(ds, cases);
  }, 600_000);
});
