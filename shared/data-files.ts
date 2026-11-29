/**
 * Lepak JSON data files (format version 1): manifest, basemap, venues, places.
 * Written by the pipeline into web/public/data/, read by the web app and the worker.
 * Lead-owned contract: do not change without bumping `format` and telling every brief.
 *
 * All coordinates are integer grid metres (see PROJECTION in graph-format.ts).
 * All files are plain JSON, UTF-8, no comments. Big arrays are column-wise to stay small.
 */

/** web/public/data/manifest.json. Never cached by the browser; every other file has a content hash in its name. */
export interface Manifest {
  format: 1;
  buildId: number; // same value in graph.bin, roads.bin, venues.json, places.json, basemap.json
  builtAt: string; // ISO time of the pipeline run
  osmDataAt: string; // ISO time of the OSM data (Overpass timestamp_osm_base or download time)
  attribution: string; // "© OpenStreetMap contributors"
  licence: string; // "ODbL-1.0"
  bbox: { minX: number; minY: number; maxX: number; maxY: number }; // land extent, grid metres
  counts: { nodes: number; arcs: number; segs: number; points: number; venues: number; places: number };
  files: {
    graph: DataFileRef; // graph.<hash8>.bin.gz
    roads: DataFileRef; // roads.<hash8>.bin.gz
    basemap: DataFileRef; // basemap.<hash8>.json
    venues: DataFileRef; // venues.<hash8>.json
    places: DataFileRef; // places.<hash8>.json
  };
}
export interface DataFileRef {
  path: string; // relative to manifest.json
  bytes: number; // size on the wire (compressed size for .gz)
  sha256: string; // hex, of the file as served
}

/**
 * basemap.json: shapes to paint under the roads.
 * A polygon is a list of rings; ring 0 is the outer ring, the rest are holes.
 * A ring is a flat list [x0, y0, x1, y1, ...] of ints, not closed (first point not repeated).
 * Draw each polygon as one Path2D with fill rule "evenodd". Painting order: water background,
 * land, park, water (inland water drawn over land).
 */
export interface BasemapFile {
  format: 1;
  buildId: number;
  land: number[][][]; // Singapore land, incl. Sentosa, Ubin, Tekong, Jurong Island
  water: number[][][]; // reservoirs, lakes, rivers, canals wide enough to see
  park: number[][][]; // parks, nature reserves, forest, golf courses
}

/** Venue categories, best first when times tie (see engine venue ranking). */
export const VENUE_CATEGORIES = ["mall", "hawker", "food_court", "cafe"] as const;
export const DEFAULT_VENUE_CATEGORIES = ["mall", "cafe"] as const; // user decision 2026-11-28; hawker and food_court are opt-in in settings
export type VenueCategory = (typeof VENUE_CATEGORIES)[number];

/**
 * venues.json: pre-baked meeting places from OSM, column-wise (index i across all arrays).
 * `node` is the graph node the venue is reached from (nearest SNAP node), `walkSec` the
 * straight-line walk from that node to the venue at 4.5 km/h, rounded up. Venues with walkSec > 600 are dropped.
 */
export interface VenuesFile {
  format: 1;
  buildId: number;
  name: string[];
  cat: number[]; // index into VENUE_CATEGORIES
  x: number[];
  y: number[];
  node: number[];
  walkSec: number[];
  osm: string[]; // "n123" | "w456" | "r789", for debugging and future links
}

/** Place-name kinds, coarse to fine. */
export const PLACE_KINDS = ["town", "suburb", "quarter", "neighbourhood"] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];

/**
 * places.json: area names for headlines ("Meet in Bishan"), friend labels after picking on the
 * map, and the quick-pick list in the address field. Column-wise.
 */
export interface PlacesFile {
  format: 1;
  buildId: number;
  name: string[];
  kind: number[]; // index into PLACE_KINDS
  x: number[];
  y: number[];
}

/** Venue as the engine and UI pass it around (row form of VenuesFile). */
export interface Venue {
  id: number; // row index in venues.json
  name: string;
  cat: VenueCategory;
  x: number;
  y: number;
  node: number;
  walkSec: number;
}
