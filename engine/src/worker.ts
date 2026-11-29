/**
 * Search worker: implements shared/protocol.ts. All logic lives in EngineHost so Node tests can
 * drive it without a Worker; the bottom of the file attaches it to the worker global scope.
 */
import type { Graph } from "../../shared/graph-format.ts";
import { fetchGunzip, lonLatToXY, parseGraph, xyToLonLat } from "../../shared/graph-format.ts";
import type { VenuesFile } from "../../shared/data-files.ts";
import { DEFAULT_VENUE_CATEGORIES } from "../../shared/data-files.ts";
import type {
  ErrorCode, FromWorker, InitMsg, ResultMsg, SearchMsg, SnapMsg, ToWorker, VenueHit,
} from "../../shared/protocol.ts";
import { buildSnapIndex, snapNearest } from "./snap.ts";
import type { SnapIndex } from "./snap.ts";
import { DEFAULT_VENUE_SLACK_DS, searchFair, searchTotal, validateSources } from "./search.ts";
import type { RankedVenue, SearchOutput } from "./search.ts";
import { categoryMask, toEngineVenues } from "./venues.ts";
import type { EngineVenues } from "./venues.ts";

export interface Loader {
  graph(url: string): Promise<ArrayBuffer>;
  venues(url: string): Promise<VenuesFile>;
}

const fetchLoader: Loader = {
  graph: (url) => fetchGunzip(url),
  async venues(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`fetch ${url}: HTTP ${res.status}`);
    return (await res.json()) as VenuesFile;
  },
};

type Post = (msg: FromWorker, transfer?: Transferable[]) => void;

class BadRequest extends Error {}

interface Ready {
  g: Graph;
  venues: EngineVenues;
  snap: SnapIndex;
}

export class EngineHost {
  private ready: Ready | null = null;
  private initPromise: Promise<void> | null = null;
  private queue: (SnapMsg | SearchMsg)[] = [];
  private scheduled = false;

  private readonly post: Post;
  private readonly loader: Loader;
  private readonly now: () => number;

  constructor(post: Post, loader: Loader = fetchLoader, now: () => number = () => performance.now()) {
    this.post = post;
    this.loader = loader;
    this.now = now;
  }

  /** Entry point for every message from the main thread. */
  handle(msg: ToWorker): void {
    switch (msg.type) {
      case "init":
        this.initPromise = this.init(msg);
        return;
      case "cancel":
        this.queue = this.queue.filter((m) => m.reqId !== msg.reqId);
        return;
      case "search":
        // A newer search supersedes every older one that has not started yet.
        this.queue = this.queue.filter((m) => m.type !== "search");
        this.queue.push(msg);
        break;
      case "snap":
        this.queue.push(msg);
        break;
      default:
        return;
    }
    if (!this.scheduled) {
      this.scheduled = true;
      setTimeout(() => void this.drain(), 0); // a macrotask, so messages sent meanwhile can supersede
    }
  }

  private async init(msg: InitMsg): Promise<void> {
    const t0 = this.now();
    try {
      const [buf, vf] = await Promise.all([this.loader.graph(msg.graphUrl), this.loader.venues(msg.venuesUrl)]);
      const g = parseGraph(buf);
      if (vf.buildId !== g.buildId) throw new Error(`buildId mismatch: graph ${g.buildId}, venues ${vf.buildId}`);
      const venues = toEngineVenues(vf, g.nodeCount);
      const snap = buildSnapIndex(g);
      this.ready = { g, venues, snap };
      this.post({
        type: "ready", buildId: g.buildId, nodes: g.nodeCount, arcs: g.arcCount, segs: g.segCount,
        venues: venues.node.length, loadMs: Math.round(this.now() - t0),
      });
    } catch (e) {
      this.ready = null;
      this.post({ type: "error", reqId: null, code: "load_failed", message: errMsg(e) });
    }
  }

  private async drain(): Promise<void> {
    if (this.initPromise) await this.initPromise;
    this.scheduled = false;
    const batch = this.queue;
    this.queue = [];
    for (const m of batch) {
      if (!this.ready) {
        this.post({ type: "error", reqId: m.reqId, code: "not_ready", message: "engine is not ready" });
        continue;
      }
      try {
        if (m.type === "snap") this.doSnap(this.ready, m);
        else this.doSearch(this.ready, m);
      } catch (e) {
        const code: ErrorCode = e instanceof BadRequest ? "bad_request" : "internal";
        this.post({ type: "error", reqId: m.reqId, code, message: errMsg(e) });
      }
    }
  }

  private doSnap(r: Ready, m: SnapMsg): void {
    if (!Array.isArray(m.points)) throw new BadRequest("points must be an array");
    const maxDistM = m.maxDistM ?? 1500;
    const results = m.points.map((p) => {
      if (!Number.isFinite(p?.lon) || !Number.isFinite(p?.lat)) throw new BadRequest("point needs finite lon and lat");
      const [x, y] = lonLatToXY(p.lon, p.lat);
      return snapNearest(r.g, r.snap, x, y, maxDistM);
    });
    this.post({ type: "snapped", reqId: m.reqId, results });
  }

  private doSearch(r: Ready, m: SearchMsg): void {
    if (m.rule !== "fair" && m.rule !== "total") throw new BadRequest(`unknown rule ${String(m.rule)}`);
    if (!Array.isArray(m.sources) || m.sources.some((s) => !Array.isArray(s))) throw new BadRequest("sources must be an array of seed arrays");
    let catMask: number;
    try {
      validateSources(r.g, m.sources);
      catMask = categoryMask(m.venueCategories ?? DEFAULT_VENUE_CATEGORIES);
    } catch (e) {
      throw new BadRequest(errMsg(e));
    }
    const baseline = m.baseline ?? true;
    const t0 = this.now();
    const out = m.rule === "fair"
      ? searchFair(r.g, r.venues, m.sources, { venueSlackDs: m.venueSlackDs ?? DEFAULT_VENUE_SLACK_DS, baseline, catMask })
      : searchTotal(r.g, r.venues, m.sources, { baseline, catMask });
    const ms = Math.round((this.now() - t0) * 10) / 10;
    const { msg, transfer } = toResult(r, m.reqId, out, ms);
    this.post(msg, transfer);
  }
}

function toResult(r: Ready, reqId: number, out: SearchOutput, ms: number): { msg: ResultMsg; transfer: Transferable[] } {
  const { g, venues } = r;
  const hit = (v: RankedVenue): VenueHit => {
    const meta = venues.meta[v.id];
    return { id: v.id, name: meta.name, cat: meta.cat, x: meta.x, y: meta.y, node: meta.node, maxDs: v.maxDs, sumDs: v.sumDs };
  };
  const pt = (node: number) => ({ x: g.nodeX[node], y: g.nodeY[node] });
  const [lon, lat] = xyToLonLat(g.nodeX[out.spotNode], g.nodeY[out.spotNode]);
  const msg: ResultMsg = {
    type: "result", reqId, rule: out.rule,
    meet: { node: out.meet.node, ...pt(out.meet.node), maxDs: out.meet.maxDs, sumDs: out.meet.sumDs },
    venue: out.venue ? hit(out.venue) : null,
    alternatives: out.alternatives.map(hit),
    spot: { node: out.spotNode, ...pt(out.spotNode), lon, lat },
    trips: out.trips,
    events: out.events,
    checked: out.checked,
    baselineChecked: out.baselineChecked,
    ms,
  };
  const transfer: Transferable[] = [out.events.friend.buffer, out.events.seg.buffer, out.events.checked.buffer];
  for (const t of out.trips) transfer.push(t.segs.buffer);
  return { msg, transfer: transfer as Transferable[] };
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// Attach to the worker global scope (not in Node, not on the main thread).
if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  const host = new EngineHost((msg, transfer) => self.postMessage(msg, transfer ?? []));
  self.onmessage = (e: MessageEvent<ToWorker>) => host.handle(e.data);
}
