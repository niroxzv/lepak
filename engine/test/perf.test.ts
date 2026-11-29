import { describe, expect, it } from "vitest";
import { searchFair, searchTotal } from "../src/search.ts";
import { REAL_DATA_DIR, SYNTHETIC_DIR, hasRealData, isMeet, loadDataset } from "./helpers.ts";

// Logs a timing table (median of 7 runs, ms, from Node). Uses the real graph when A has delivered
// web/public/data, otherwise the synthetic fixture so the test still exercises the code.
const real = hasRealData();
const ds = loadDataset(real ? REAL_DATA_DIR : SYNTHETIC_DIR);
const { g } = ds;

/** k nodes spread as far apart as possible (first = a corner, then farthest-point sampling). */
function spread(k: number, offset: number): number[] {
  const pool: number[] = [];
  for (let u = offset; u < g.nodeCount; u += Math.max(1, Math.floor(g.nodeCount / 400))) if (isMeet(g, u)) pool.push(u);
  const d2 = (a: number, b: number) => (g.nodeX[a] - g.nodeX[b]) ** 2 + (g.nodeY[a] - g.nodeY[b]) ** 2;
  const picked = [pool[0]];
  while (picked.length < k) {
    let best = pool[0], bd = -1;
    for (const u of pool) {
      const d = Math.min(...picked.map((p) => d2(u, p)));
      if (d > bd) { bd = d; best = u; }
    }
    picked.push(best);
  }
  return picked;
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

describe(`perf (${real ? "real graph" : "synthetic fixture"})`, () => {
  it("timing table for k = 2, 4, 6", () => {
    const rows: string[] = [];
    for (const k of [2, 4, 6]) {
      const sources = spread(k, 0).map((node) => [{ node, offsetDs: 0 }]);
      for (const rule of ["fair", "total"] as const) {
        const run = () => (rule === "fair"
          ? searchFair(g, ds.venues, sources, { venueSlackDs: 3000, baseline: true })
          : searchTotal(g, ds.venues, sources, { baseline: true }));
        run(); // warm up
        const times: number[] = [];
        let out = run();
        for (let i = 0; i < 7; i++) {
          const t0 = performance.now();
          out = run();
          times.push(performance.now() - t0);
        }
        const noBase = (() => {
          const ts: number[] = [];
          for (let i = 0; i < 7; i++) {
            const t0 = performance.now();
            if (rule === "fair") searchFair(g, ds.venues, sources, { venueSlackDs: 3000, baseline: false });
            else searchTotal(g, ds.venues, sources, { baseline: false });
            ts.push(performance.now() - t0);
          }
          return median(ts);
        })();
        rows.push(`k=${k} ${rule.padEnd(5)} ${median(times).toFixed(1).padStart(7)} ms (with baseline)  ${noBase.toFixed(1).padStart(7)} ms (without)  checked=${out.checked} baseline=${out.baselineChecked} events=${out.events.count}`);
        expect(out.trips.length).toBe(k);
      }
    }
    console.log(`\nPERF ${real ? "real graph" : "synthetic fixture"}: nodes=${g.nodeCount} arcs=${g.arcCount}\n${rows.join("\n")}`);
  }, 120_000);
});
