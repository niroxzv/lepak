/**
 * Fair (minimax) and total (min-sum) meeting search. ARCHITECTURE section 3 is normative.
 * Integer deciseconds everywhere; typed arrays are preallocated per graph and reused, so the
 * pop/relax loops allocate nothing.
 */
import type { Graph } from "../../shared/graph-format.ts";
import { NODE_FLAG } from "../../shared/graph-format.ts";
import type { Seed, SearchEvents, Trip } from "../../shared/protocol.ts";
import { MinHeap } from "./heap.ts";
import type { EngineVenues } from "./venues.ts";

export const INF = 0xffffffff;
export const MAX_FRIENDS = 6;
export const DEFAULT_VENUE_SLACK_DS = 3000;
const ALL_CATS = 0b1111;

/** Whole minutes, integer maths (never Math.round). */
export const bucket = (ds: number): number => Math.floor((ds + 300) / 600);

export interface FairOpts {
  venueSlackDs: number;
  baseline: boolean;
  /** Allowed venue categories as a bit mask (see categoryMask). Default: all. */
  catMask?: number;
}
export interface TotalOpts {
  baseline: boolean;
  catMask?: number;
}

export interface RankedVenue {
  id: number;
  maxDs: number; // longest trip incl. walk
  sumDs: number; // total of trips incl. walk
}

/** ResultMsg minus type/reqId/ms (and with node ids instead of coordinates), plus test-only fields. */
export interface SearchOutput {
  rule: "fair" | "total";
  k: number;
  meet: { node: number; maxDs: number; sumDs: number };
  venue: RankedVenue | null;
  alternatives: RankedVenue[];
  spotNode: number;
  trips: Trip[];
  events: SearchEvents;
  checked: number;
  baselineChecked: number | null;
  // ---- for tests / diagnostics
  /** Seed node each trip starts from. */
  tripSeed: number[];
  /** Distance of each event's node at the time it settled. */
  eventDs: Uint32Array;
  /** dist[i][u] per friend (INF = not settled). Views into the shared workspace: valid until the next search. */
  dist: Uint32Array[];
}

// ------------------------------------------------------------------ workspace
class Workspace {
  readonly N: number;
  readonly k: number;
  readonly dist: Uint32Array; // k*N, index friend*N+node
  readonly settled: Uint8Array;
  readonly parent: Int32Array; // arc index or -1
  readonly cnt: Uint8Array; // N
  readonly bdist: Uint32Array; // baseline scratch (one friend)
  readonly bset: Uint8Array;
  readonly heap = new MinHeap(1 << 14);
  evCap = 1 << 14;
  evFriend = new Uint8Array(this.evCap);
  evSeg = new Uint32Array(this.evCap);
  evChecked = new Uint32Array(this.evCap);
  evDs = new Uint32Array(this.evCap);
  evCount = 0;
  // top-4 venue scratch
  readonly topId = new Int32Array(4);
  readonly topA = new Float64Array(4);
  readonly topB = new Float64Array(4);
  readonly topC = new Float64Array(4);
  readonly topMax = new Float64Array(4);
  readonly topSum = new Float64Array(4);
  topN = 0;

  constructor(N: number, k: number) {
    this.N = N;
    this.k = k;
    this.dist = new Uint32Array(k * N);
    this.settled = new Uint8Array(k * N);
    this.parent = new Int32Array(k * N);
    this.cnt = new Uint8Array(N);
    this.bdist = new Uint32Array(N);
    this.bset = new Uint8Array(N);
  }

  reset(k: number): void {
    const n = k * this.N;
    this.dist.fill(INF, 0, n);
    this.settled.fill(0, 0, n);
    this.parent.fill(-1, 0, n);
    this.cnt.fill(0);
    this.heap.clear();
    this.evCount = 0;
  }

  pushEvent(friend: number, seg: number, checked: number, ds: number): void {
    if (this.evCount === this.evCap) {
      const cap = this.evCap * 2;
      const f = new Uint8Array(cap), s = new Uint32Array(cap), c = new Uint32Array(cap), d = new Uint32Array(cap);
      f.set(this.evFriend); s.set(this.evSeg); c.set(this.evChecked); d.set(this.evDs);
      this.evFriend = f; this.evSeg = s; this.evChecked = c; this.evDs = d;
      this.evCap = cap;
    }
    const j = this.evCount++;
    this.evFriend[j] = friend;
    this.evSeg[j] = seg;
    this.evChecked[j] = checked;
    this.evDs[j] = ds;
  }
}

const cache = new WeakMap<Graph, Workspace>();
function workspaceFor(g: Graph, k: number): Workspace {
  let ws = cache.get(g);
  if (!ws || ws.k < k) {
    ws = new Workspace(g.nodeCount, Math.max(k, ws ? ws.k : 0));
    cache.set(g, ws);
  }
  return ws;
}

export function validateSources(g: Graph, sources: Seed[][]): void {
  if (sources.length < 1 || sources.length > MAX_FRIENDS) throw new Error(`sources.length must be 1..${MAX_FRIENDS}`);
  for (const seeds of sources) {
    if (seeds.length < 1) throw new Error("every friend needs at least one seed");
    for (const s of seeds) {
      if (!Number.isInteger(s.node) || s.node < 0 || s.node >= g.nodeCount) throw new Error(`bad seed node ${s.node}`);
      if (!Number.isInteger(s.offsetDs) || s.offsetDs < 0) throw new Error(`bad seed offset ${s.offsetDs}`);
    }
  }
}

function pushSeeds(ws: Workspace, sources: Seed[][]): void {
  const N = ws.N;
  for (let i = 0; i < sources.length; i++) {
    for (const s of sources[i]) {
      const idx = i * N + s.node;
      if (s.offsetDs < ws.dist[idx]) {
        ws.dist[idx] = s.offsetDs;
        ws.heap.push(s.offsetDs, idx);
      }
    }
  }
}

// ------------------------------------------------------------------ venue ranking
/** Insert a candidate into the sorted top-4 (lexicographic on a, b, c, id). */
function topOffer(ws: Workspace, id: number, a: number, b: number, c: number, maxDs: number, sumDs: number): void {
  const { topId, topA, topB, topC } = ws;
  let pos = ws.topN;
  while (pos > 0) {
    const p = pos - 1;
    const less = a < topA[p] || (a === topA[p] && (b < topB[p] || (b === topB[p] && (c < topC[p] || (c === topC[p] && id < topId[p])))));
    if (!less) break;
    pos = p;
  }
  if (pos >= 4) return;
  const last = Math.min(ws.topN, 3);
  for (let j = last; j > pos; j--) {
    topId[j] = topId[j - 1]; topA[j] = topA[j - 1]; topB[j] = topB[j - 1]; topC[j] = topC[j - 1];
    ws.topMax[j] = ws.topMax[j - 1]; ws.topSum[j] = ws.topSum[j - 1];
  }
  topId[pos] = id; topA[pos] = a; topB[pos] = b; topC[pos] = c;
  ws.topMax[pos] = maxDs; ws.topSum[pos] = sumDs;
  if (ws.topN < 4) ws.topN++;
}

function topResult(ws: Workspace): { venue: RankedVenue | null; alternatives: RankedVenue[] } {
  const out: RankedVenue[] = [];
  for (let j = 0; j < ws.topN; j++) out.push({ id: ws.topId[j], maxDs: ws.topMax[j], sumDs: ws.topSum[j] });
  return { venue: out.length ? out[0] : null, alternatives: out.slice(1) };
}

/**
 * Rank venues. fair: bucket(maxDs), cat, sumDs, id.  total: bucket(sumDs), cat, maxDs, id.
 * Only venues whose node was settled by all k friends are candidates (fair: guaranteed within the slack).
 */
function rankVenues(ws: Workspace, V: EngineVenues, k: number, catMask: number, fair: boolean): void {
  const N = ws.N, dist = ws.dist, cnt = ws.cnt;
  ws.topN = 0;
  for (let v = 0; v < V.node.length; v++) {
    if (!((catMask >> V.cat[v]) & 1)) continue;
    const nd = V.node[v];
    if (cnt[nd] !== k) continue;
    let mx = 0, sm = 0;
    for (let i = 0; i < k; i++) {
      const d = dist[i * N + nd];
      if (d > mx) mx = d;
      sm += d;
    }
    const maxDs = mx + V.walkDs[v];
    const sumDs = sm + k * V.walkDs[v];
    if (fair) topOffer(ws, v, bucket(maxDs), V.cat[v], sumDs, maxDs, sumDs);
    else topOffer(ws, v, bucket(sumDs), V.cat[v], maxDs, maxDs, sumDs);
  }
}

// ------------------------------------------------------------------ trips and results
/** Tail node of arc `a` (largest u with arcOffset[u] <= a). */
function arcTail(g: Graph, a: number): number {
  const off = g.arcOffset;
  let lo = 0, hi = g.nodeCount - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (off[mid] <= a) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function buildTrips(g: Graph, ws: Workspace, k: number, spot: number): { trips: Trip[]; tripSeed: number[] } {
  const N = ws.N, parent = ws.parent;
  const trips: Trip[] = [];
  const tripSeed: number[] = [];
  for (let i = 0; i < k; i++) {
    let n = 0;
    let u = spot;
    for (let a = parent[i * N + u]; a >= 0; a = parent[i * N + u]) { n++; u = arcTail(g, a); }
    const segs = new Uint32Array(n);
    u = spot;
    for (let j = n - 1; j >= 0; j--) {
      const a = parent[i * N + u];
      segs[j] = g.arcSeg[a];
      u = arcTail(g, a);
    }
    tripSeed.push(u);
    trips.push({ friend: i, timeDs: ws.dist[i * N + spot], segs });
  }
  return { trips, tripSeed };
}

function takeEvents(ws: Workspace): { events: SearchEvents; eventDs: Uint32Array } {
  const n = ws.evCount;
  return {
    events: { count: n, friend: ws.evFriend.slice(0, n), seg: ws.evSeg.slice(0, n), checked: ws.evChecked.slice(0, n) },
    eventDs: ws.evDs.slice(0, n),
  };
}

/** Full Dijkstra per friend that only counts relaxations (arcs into unsettled nodes). */
function countBaseline(g: Graph, ws: Workspace, sources: Seed[][]): number {
  const { bdist, bset, heap } = ws;
  const { arcOffset, arcTarget, arcWeight } = g;
  let checked = 0;
  for (const seeds of sources) {
    bdist.fill(INF);
    bset.fill(0);
    heap.clear();
    for (const s of seeds) {
      if (s.offsetDs < bdist[s.node]) {
        bdist[s.node] = s.offsetDs;
        heap.push(s.offsetDs, s.node);
      }
    }
    while (heap.size > 0) {
      heap.pop();
      const u = heap.val;
      if (bset[u]) continue;
      bset[u] = 1;
      const d = heap.key;
      for (let a = arcOffset[u], e = arcOffset[u + 1]; a < e; a++) {
        const v = arcTarget[a];
        if (bset[v]) continue;
        checked++;
        const nd = d + arcWeight[a];
        if (nd < bdist[v]) {
          bdist[v] = nd;
          heap.push(nd, v);
        }
      }
    }
  }
  heap.clear();
  return checked;
}

// ------------------------------------------------------------------ fair
export function searchFair(g: Graph, venues: EngineVenues, sources: Seed[][], opts: FairOpts): SearchOutput {
  validateSources(g, sources);
  const k = sources.length, N = g.nodeCount;
  const ws = workspaceFor(g, k);
  ws.reset(k);
  const { dist, settled, parent, cnt, heap } = ws;
  const { arcOffset, arcTarget, arcWeight, arcSeg, nodeFlags } = g;
  const catMask = opts.catMask ?? ALL_CATS;
  pushSeeds(ws, sources);

  let checked = 0;
  let tStar = -1, winner = -1, winSum = 0;

  // Phase 1: pop until every candidate completed at the optimum T* has been seen.
  while (heap.size > 0) {
    if (tStar >= 0 && heap.peekKey() > tStar) break;
    heap.pop();
    const idx = heap.val;
    if (settled[idx]) continue;
    settled[idx] = 1;
    const d = heap.key;
    const u = idx % N;
    const i = (idx - u) / N;
    const pa = parent[idx];
    if (pa >= 0) ws.pushEvent(i, arcSeg[pa], checked, d);
    if (++cnt[u] === k && (nodeFlags[u] & NODE_FLAG.MEET)) {
      let sm = 0;
      for (let j = 0; j < k; j++) sm += dist[j * N + u];
      if (tStar < 0) { tStar = d; winner = u; winSum = sm; }
      else if (sm < winSum || (sm === winSum && u < winner)) { winner = u; winSum = sm; }
    }
    const base = i * N;
    for (let a = arcOffset[u], e = arcOffset[u + 1]; a < e; a++) {
      const vi = base + arcTarget[a];
      if (settled[vi]) continue;
      checked++;
      const nd = d + arcWeight[a];
      if (nd < dist[vi]) {
        dist[vi] = nd;
        parent[vi] = a;
        heap.push(nd, vi);
      }
    }
  }
  if (winner < 0) throw new Error("no meeting node is reachable by all friends");
  const events = takeEvents(ws);

  // Phase 2: settle everything within the slack so venue distances are exact. No events.
  let meetMax = 0;
  for (let j = 0; j < k; j++) if (dist[j * N + winner] > meetMax) meetMax = dist[j * N + winner];
  let venue: RankedVenue | null = null;
  let alternatives: RankedVenue[] = [];
  if (catMask !== 0 && venues.node.length > 0) {
    const limit = tStar + opts.venueSlackDs;
    while (heap.size > 0 && heap.peekKey() <= limit) {
      heap.pop();
      const idx = heap.val;
      if (settled[idx]) continue;
      settled[idx] = 1;
      const d = heap.key;
      const u = idx % N;
      const base = idx - u;
      cnt[u]++;
      for (let a = arcOffset[u], e = arcOffset[u + 1]; a < e; a++) {
        const vi = base + arcTarget[a];
        if (settled[vi]) continue;
        const nd = d + arcWeight[a];
        if (nd < dist[vi]) {
          dist[vi] = nd;
          parent[vi] = a;
          heap.push(nd, vi);
        }
      }
    }
    rankVenues(ws, venues, k, catMask, true);
    ({ venue, alternatives } = topResult(ws));
  }

  const spotNode = venue ? venues.node[venue.id] : winner;
  const { trips, tripSeed } = buildTrips(g, ws, k, spotNode);
  heap.clear();
  const baselineChecked = opts.baseline ? countBaseline(g, ws, sources) : null;
  return {
    rule: "fair", k,
    meet: { node: winner, maxDs: meetMax, sumDs: winSum },
    venue, alternatives, spotNode, trips, tripSeed,
    events: events.events, eventDs: events.eventDs,
    checked, baselineChecked,
    dist: Array.from({ length: k }, (_, i) => dist.subarray(i * N, (i + 1) * N)),
  };
}

// ------------------------------------------------------------------ total
export function searchTotal(g: Graph, venues: EngineVenues, sources: Seed[][], opts: TotalOpts): SearchOutput {
  validateSources(g, sources);
  const k = sources.length, N = g.nodeCount;
  const ws = workspaceFor(g, k);
  ws.reset(k);
  const { dist, settled, parent, cnt, heap } = ws;
  const { arcOffset, arcTarget, arcWeight, arcSeg, nodeFlags } = g;
  const catMask = opts.catMask ?? ALL_CATS;

  // k sequential full Dijkstras, one friend at a time.
  let checked = 0;
  for (let i = 0; i < k; i++) {
    const base = i * N;
    for (const s of sources[i]) {
      if (s.offsetDs < dist[base + s.node]) {
        dist[base + s.node] = s.offsetDs;
        heap.push(s.offsetDs, base + s.node);
      }
    }
    while (heap.size > 0) {
      heap.pop();
      const idx = heap.val;
      if (settled[idx]) continue;
      settled[idx] = 1;
      const d = heap.key;
      const u = idx - base;
      const pa = parent[idx];
      if (pa >= 0) ws.pushEvent(i, arcSeg[pa], checked, d);
      cnt[u]++;
      for (let a = arcOffset[u], e = arcOffset[u + 1]; a < e; a++) {
        const vi = base + arcTarget[a];
        if (settled[vi]) continue;
        checked++;
        const nd = d + arcWeight[a];
        if (nd < dist[vi]) {
          dist[vi] = nd;
          parent[vi] = a;
          heap.push(nd, vi);
        }
      }
    }
  }
  const events = takeEvents(ws);

  // Meeting node: min sum, then min max, then lowest id.
  let winner = -1, winSum = 0, winMax = 0;
  for (let u = 0; u < N; u++) {
    if (!(nodeFlags[u] & NODE_FLAG.MEET) || cnt[u] !== k) continue;
    let sm = 0, mx = 0;
    for (let j = 0; j < k; j++) {
      const d = dist[j * N + u];
      sm += d;
      if (d > mx) mx = d;
    }
    if (winner < 0 || sm < winSum || (sm === winSum && mx < winMax)) { winner = u; winSum = sm; winMax = mx; }
  }
  if (winner < 0) throw new Error("no meeting node is reachable by all friends");

  let venue: RankedVenue | null = null;
  let alternatives: RankedVenue[] = [];
  if (catMask !== 0 && venues.node.length > 0) {
    rankVenues(ws, venues, k, catMask, false);
    ({ venue, alternatives } = topResult(ws));
  }
  const spotNode = venue ? venues.node[venue.id] : winner;
  const { trips, tripSeed } = buildTrips(g, ws, k, spotNode);
  return {
    rule: "total", k,
    meet: { node: winner, maxDs: winMax, sumDs: winSum },
    venue, alternatives, spotNode, trips, tripSeed,
    events: events.events, eventDs: events.eventDs,
    checked, baselineChecked: opts.baseline ? checked : null,
    dist: Array.from({ length: k }, (_, i) => dist.subarray(i * N, (i + 1) * N)),
  };
}
