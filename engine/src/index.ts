// Public surface of the engine for tests and the web app. worker.ts is the Worker entry point.
export { parseGraph } from "../../shared/graph-format.ts";
export { MinHeap } from "./heap.ts";
export { buildSnapIndex, snapNearest, SNAP_CELL_M } from "./snap.ts";
export type { SnapIndex } from "./snap.ts";
export { toEngineVenues, categoryMask } from "./venues.ts";
export type { EngineVenues } from "./venues.ts";
export { searchFair, searchTotal, validateSources, bucket, INF, MAX_FRIENDS, DEFAULT_VENUE_SLACK_DS } from "./search.ts";
export type { SearchOutput, RankedVenue, FairOpts, TotalOpts } from "./search.ts";
export { EngineHost } from "./worker.ts";
export type { Loader } from "./worker.ts";
