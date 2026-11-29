import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lonLatToXY, xyToLonLat } from "../../shared/graph-format.ts";
import { DEFAULT_VENUE_CATEGORIES } from "../../shared/data-files.ts";
import type { VenuesFile } from "../../shared/data-files.ts";
import type { ErrorMsg, FromWorker, ReadyMsg, ResultMsg, SnappedMsg, ToWorker } from "../../shared/protocol.ts";
import { searchFair, searchTotal } from "../src/search.ts";
import { categoryMask } from "../src/venues.ts";
import { EngineHost } from "../src/worker.ts";
import type { Loader } from "../src/worker.ts";
import { SYNTHETIC_DIR, loadDataset, toArrayBuffer } from "./helpers.ts";
import { gunzipSync } from "node:zlib";

const ds = loadDataset(SYNTHETIC_DIR);
const graphBuf = toArrayBuffer(gunzipSync(readFileSync(join(SYNTHETIC_DIR, ds.manifest.files.graph.path))));

const goodLoader: Loader = {
  graph: async () => graphBuf.slice(0),
  venues: async () => ds.venuesFile,
};

interface Sent { msg: FromWorker; transfer?: Transferable[] }

function makeHost(loader: Loader = goodLoader) {
  const sent: Sent[] = [];
  const waiters: (() => void)[] = [];
  const host = new EngineHost((msg, transfer) => {
    sent.push({ msg, transfer });
    waiters.splice(0).forEach((w) => w());
  }, loader);
  const waitFor = async (n: number) => {
    while (sent.length < n) await new Promise<void>((r) => waiters.push(r));
  };
  const idle = () => new Promise<void>((r) => setTimeout(r, 30));
  return { host, sent, waitFor, idle };
}

const S = (node: number) => [{ node, offsetDs: 0 }];

describe("worker protocol (EngineHost)", () => {
  it("init -> ready, then snap and search answer", async () => {
    const { host, sent, waitFor } = makeHost();
    host.handle({ type: "init", graphUrl: "g", venuesUrl: "v" });
    await waitFor(1);
    const ready = sent[0].msg as ReadyMsg;
    expect(ready).toMatchObject({ type: "ready", buildId: ds.g.buildId, nodes: ds.g.nodeCount, arcs: ds.g.arcCount, segs: ds.g.segCount, venues: ds.venues.node.length });
    expect(ready.loadMs).toBeGreaterThanOrEqual(0);

    // snap: a point standing on a node, and one in the sea
    const u = 1234;
    const [lon, lat] = xyToLonLat(ds.g.nodeX[u], ds.g.nodeY[u]);
    host.handle({ type: "snap", reqId: 1, points: [{ lon, lat }, { lon: 103.0, lat: 0.8 }] });
    await waitFor(2);
    const snapped = sent[1].msg as SnappedMsg;
    expect(snapped.type).toBe("snapped");
    expect(snapped.reqId).toBe(1);
    expect(snapped.results[1]).toBeNull();
    const hit = snapped.results[0]!;
    expect(hit.distM).toBeLessThan(1);
    expect([hit.x, hit.y]).toEqual([ds.g.nodeX[hit.node], ds.g.nodeY[hit.node]]);
    const [px, py] = lonLatToXY(lon, lat);
    expect(Math.abs(px - ds.g.nodeX[u])).toBeLessThan(1);
    expect(Math.abs(py - ds.g.nodeY[u])).toBeLessThan(1);

    // search fair, default venue categories (mall, cafe) and slack
    const good = [...ds.venues.cat.keys()].filter((v) => ds.venues.cat[v] === 0 || ds.venues.cat[v] === 3).map((v) => ds.venues.node[v]);
    const a0 = ds.g.arcOffset[good[0]];
    const sources = [S(good[0]), S(ds.g.arcTarget[a0]), S(ds.g.arcTarget[a0 + 1])]; // friends around one venue
    host.handle({ type: "search", reqId: 2, rule: "fair", sources });
    await waitFor(3);
    const r = sent[2].msg as ResultMsg;
    const want = searchFair(ds.g, ds.venues, sources, { venueSlackDs: 3000, baseline: true, catMask: categoryMask(DEFAULT_VENUE_CATEGORIES) });
    expect(want.venue).not.toBeNull();
    expect(r.type).toBe("result");
    expect(r.reqId).toBe(2);
    expect(r.rule).toBe("fair");
    expect(r.meet.node).toBe(want.meet.node);
    expect(r.meet).toMatchObject({ x: ds.g.nodeX[want.meet.node], y: ds.g.nodeY[want.meet.node], maxDs: want.meet.maxDs, sumDs: want.meet.sumDs });
    expect(r.venue?.id).toBe(want.venue?.id);
    expect(["mall", "cafe"]).toContain(r.venue?.cat);
    expect(r.venue).toMatchObject({ name: ds.venues.meta[want.venue!.id].name, node: want.spotNode, maxDs: want.venue!.maxDs });
    expect(r.alternatives.map((a) => a.id)).toEqual(want.alternatives.map((a) => a.id));
    expect(r.spot.node).toBe(want.spotNode);
    const [slon, slat] = xyToLonLat(r.spot.x, r.spot.y);
    expect([r.spot.lon, r.spot.lat]).toEqual([slon, slat]);
    expect(r.trips.map((t) => t.timeDs)).toEqual(want.trips.map((t) => t.timeDs));
    expect(r.trips.every((t) => t.segs instanceof Uint32Array)).toBe(true);
    expect(r.events.count).toBe(want.events.count);
    expect(r.checked).toBe(want.checked);
    expect(r.baselineChecked).toBe(want.baselineChecked);
    expect(r.ms).toBeGreaterThanOrEqual(0);

    // typed arrays travel as transferables
    const transfer = sent[2].transfer ?? [];
    expect(transfer).toContain(r.events.seg.buffer);
    expect(transfer).toContain(r.events.friend.buffer);
    expect(transfer).toContain(r.events.checked.buffer);
    for (const t of r.trips) expect(transfer).toContain(t.segs.buffer);
  });

  it("total rule, venueCategories and baseline:false are honoured", async () => {
    const { host, sent, waitFor } = makeHost();
    host.handle({ type: "init", graphUrl: "g", venuesUrl: "v" });
    const sources = [S(7), S(3000)];
    host.handle({ type: "search", reqId: 5, rule: "total", sources, venueCategories: ["hawker", "food_court"], baseline: false });
    await waitFor(2);
    const r = sent[1].msg as ResultMsg;
    const want = searchTotal(ds.g, ds.venues, sources, { baseline: false, catMask: categoryMask(["hawker", "food_court"]) });
    expect(r.rule).toBe("total");
    expect(r.venue?.id).toBe(want.venue?.id);
    expect(["hawker", "food_court"]).toContain(r.venue?.cat);
    expect(r.baselineChecked).toBeNull();
    expect(r.events.count).toBe(want.events.count);

    host.handle({ type: "search", reqId: 6, rule: "fair", sources, venueCategories: [] });
    await waitFor(3);
    const none = sent[2].msg as ResultMsg;
    expect(none.venue).toBeNull();
    expect(none.alternatives).toEqual([]);
    expect(none.spot.node).toBe(none.meet.node);
  });

  it("a newer search supersedes an older pending one; cancel drops a pending one", async () => {
    const { host, sent, waitFor, idle } = makeHost();
    host.handle({ type: "init", graphUrl: "g", venuesUrl: "v" });
    await waitFor(1);
    host.handle({ type: "search", reqId: 10, rule: "fair", sources: [S(1), S(2)] });
    host.handle({ type: "search", reqId: 11, rule: "fair", sources: [S(3), S(4)] });
    await waitFor(2);
    await idle();
    const results = sent.slice(1).map((s) => s.msg);
    expect(results.map((m) => ("reqId" in m ? m.reqId : null))).toEqual([11]);

    host.handle({ type: "search", reqId: 12, rule: "total", sources: [S(3), S(4)] });
    host.handle({ type: "cancel", reqId: 12 });
    await idle();
    expect(sent.length).toBe(2);
  });

  it("errors: not_ready, bad_request, and load failures with reqId null", async () => {
    const early = makeHost();
    early.host.handle({ type: "search", reqId: 1, rule: "fair", sources: [S(1)] });
    await early.waitFor(1);
    expect(early.sent[0].msg).toMatchObject({ type: "error", reqId: 1, code: "not_ready" });

    const { host, sent, waitFor } = makeHost();
    host.handle({ type: "init", graphUrl: "g", venuesUrl: "v" });
    host.handle({ type: "search", reqId: 2, rule: "fair", sources: [S(ds.g.nodeCount + 5)] });
    await waitFor(2);
    expect(sent[1].msg).toMatchObject({ type: "error", reqId: 2, code: "bad_request" });
    host.handle({ type: "search", reqId: 3, rule: "bogus", sources: [S(1)] } as unknown as ToWorker);
    await waitFor(3);
    expect(sent[2].msg).toMatchObject({ type: "error", reqId: 3, code: "bad_request" });
    host.handle({ type: "search", reqId: 4, rule: "fair", sources: [S(1)], venueCategories: ["zoo"] } as unknown as ToWorker);
    await waitFor(4);
    expect(sent[3].msg).toMatchObject({ type: "error", reqId: 4, code: "bad_request" });

    const failing = makeHost({ graph: async () => { throw new Error("HTTP 404"); }, venues: goodLoader.venues });
    failing.host.handle({ type: "init", graphUrl: "g", venuesUrl: "v" });
    await failing.waitFor(1);
    expect(failing.sent[0].msg).toMatchObject({ type: "error", reqId: null, code: "load_failed" });

    const mismatch = makeHost({ graph: goodLoader.graph, venues: async () => ({ ...ds.venuesFile, buildId: ds.g.buildId + 1 }) as VenuesFile });
    mismatch.host.handle({ type: "init", graphUrl: "g", venuesUrl: "v" });
    await mismatch.waitFor(1);
    const err = mismatch.sent[0].msg as ErrorMsg;
    expect(err).toMatchObject({ type: "error", reqId: null, code: "load_failed" });
    expect(err.message).toMatch(/buildId/);
  });
});
