/**
 * Message protocol between the web app (main thread) and the search worker (engine/src/worker.ts).
 * Lead-owned contract. Version 1.
 *
 * Units: every time is an integer in DECISECONDS (graph WEIGHT_UNIT_MS = 100), suffix `Ds`.
 * Coordinates: grid metres (x east, y south) unless the field says lon/lat.
 *
 * Flow:
 *   main  -> {type:"init"}                    worker -> {type:"ready"} | {type:"error"}
 *   main  -> {type:"snap", reqId}             worker -> {type:"snapped", reqId}
 *   main  -> {type:"search", reqId}           worker -> {type:"result", reqId} | {type:"error", reqId}
 *   main  -> {type:"cancel", reqId}           (worker drops the result of that request if still running)
 * Requests are handled one at a time in arrival order. A new "search" implicitly cancels older ones.
 * Typed arrays in "result" are sent as transferables (zero copy).
 */
import type { VenueCategory } from "./data-files.ts";

export type Rule = "fair" | "total";

// ------------------------------------------------------------------ main -> worker
export interface InitMsg {
  type: "init";
  graphUrl: string; // absolute URL of graph.<hash>.bin.gz
  venuesUrl: string; // absolute URL of venues.<hash>.json
}

export interface SnapMsg {
  type: "snap";
  reqId: number;
  points: { lon: number; lat: number }[];
  maxDistM?: number; // default 1500; farther than this -> null
}

/** One way into the graph for a friend: start at `node` having already spent `offsetDs`. */
export interface Seed {
  node: number;
  offsetDs: number;
}

export interface SearchMsg {
  type: "search";
  reqId: number;
  rule: Rule;
  /** sources[i] = seeds of friend i (v1: exactly one seed with offsetDs 0). 1 <= length <= 6. */
  sources: Seed[][];
  /** Extra search beyond the fair optimum used to find venues. Default 3000 (5 min). */
  venueSlackDs?: number;
  /** Also run one full search per friend to report baselineChecked for the "less work" chip. Default true. */
  baseline?: boolean;
  /**
   * Venue kinds to suggest (user setting). Default DEFAULT_VENUE_CATEGORIES = ["mall", "cafe"]
   * (user decision 2026-11-28). Empty array = no venue, just the junction.
   */
  venueCategories?: VenueCategory[];
}

export interface CancelMsg {
  type: "cancel";
  reqId: number;
}

export type ToWorker = InitMsg | SnapMsg | SearchMsg | CancelMsg;

// ------------------------------------------------------------------ worker -> main
export interface ReadyMsg {
  type: "ready";
  buildId: number;
  nodes: number;
  arcs: number;
  segs: number;
  venues: number;
  loadMs: number;
}

export interface SnapHit {
  node: number;
  x: number; // snapped node position, grid metres
  y: number;
  distM: number; // straight-line distance from the asked point to the node
}

export interface SnappedMsg {
  type: "snapped";
  reqId: number;
  results: (SnapHit | null)[]; // same order as SnapMsg.points
}

export interface VenueHit {
  id: number; // row in venues.json
  name: string;
  cat: VenueCategory;
  x: number;
  y: number;
  node: number;
  maxDs: number; // longest trip incl. walk
  sumDs: number; // total of trips incl. walk
}

export interface Trip {
  friend: number; // index into sources
  timeDs: number; // drive time to the spot's node (walk not included)
  /** Road segments in travel order: segId | SEG_DIR_BIT when driven against the stored geometry. */
  segs: Uint32Array;
}

/**
 * The spreading animation, in settle order. Event j: friend `friend[j]` settled a node via
 * segment `seg[j]` (same encoding as Trip.segs); `checked[j]` = roads checked so far (counter).
 * Only settles up to the moment the optimum is known are included (not the venue slack phase).
 * For rule "total" the events of friend 0 come first, then friend 1, ... (one friend at a time).
 */
export interface SearchEvents {
  count: number;
  friend: Uint8Array;
  seg: Uint32Array;
  checked: Uint32Array;
}

export interface ResultMsg {
  type: "result";
  reqId: number;
  rule: Rule;
  /** Best junction under the rule (before venue choice). */
  meet: { node: number; x: number; y: number; maxDs: number; sumDs: number };
  /** Chosen venue, or null when none qualifies (then the spot is `meet`). */
  venue: VenueHit | null;
  /** Next best venues (up to 3), same ranking, excluding `venue`. */
  alternatives: VenueHit[];
  /** The spot everyone travels to: the venue's node if any, else meet.node. */
  spot: { node: number; x: number; y: number; lon: number; lat: number };
  /** One per friend, routes to `spot.node`. */
  trips: Trip[];
  events: SearchEvents;
  checked: number; // arc relaxations done for this answer (fair: until the optimum, excl. slack phase)
  baselineChecked: number | null; // relaxations of one full search per friend (null if baseline=false)
  ms: number; // worker compute time
}

export type ErrorCode = "not_ready" | "bad_request" | "load_failed" | "internal";
export interface ErrorMsg {
  type: "error";
  reqId: number | null; // null for init errors
  code: ErrorCode;
  message: string;
}

export type FromWorker = ReadyMsg | SnappedMsg | ResultMsg | ErrorMsg;
