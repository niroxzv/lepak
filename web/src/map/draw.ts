import type { BasemapFile } from "@shared/data-files.ts";
import type { Roads } from "@shared/graph-format.ts";
import { SEG_DIR_BIT, SEG_ID_MASK } from "@shared/graph-format.ts";
import type { SearchEvents } from "@shared/protocol.ts";
import { ROAD_GROUPS } from "../theme/mapTheme.ts";

/** Screen = grid * s + (ox, oy), in CSS px. */
export interface View {
  s: number;
  ox: number;
  oy: number;
}

export interface Ground {
  water: string;
  land: string;
  park: string;
}
export interface RoadStyle {
  road: string;
  fast: string;
  casing: string | null;
  rLW: number;
  fLW: number;
}

// ---------------------------------------------------------------- polygons
// Shapes are built once in grid metres and drawn through a canvas transform, so a redraw is a few stroke/fill
// calls instead of rebuilding tens of thousands of screen-space points in JavaScript.
const polyCache = new WeakMap<number[][][], Path2D>();
function fillPolys(g: CanvasRenderingContext2D, polys: number[][][], v: View, color: string) {
  let path = polyCache.get(polys);
  if (!path) {
    path = new Path2D();
    for (const rings of polys) {
      for (const r of rings) {
        for (let i = 0; i < r.length; i += 2) {
          if (i === 0) path.moveTo(r[i]!, r[i + 1]!);
          else path.lineTo(r[i]!, r[i + 1]!);
        }
        path.closePath();
      }
    }
    polyCache.set(polys, path);
  }
  g.save();
  g.transform(v.s, 0, 0, v.s, v.ox, v.oy);
  g.fillStyle = color;
  g.fill(path, "evenodd");
  g.restore();
}

/** Water background, then land, park, and inland water over them (the order the data contract asks for). */
export function drawGround(g: CanvasRenderingContext2D, bm: BasemapFile, v: View, w: number, h: number, c: Ground) {
  g.clearRect(0, 0, w, h);
  g.fillStyle = c.water;
  g.fillRect(0, 0, w, h);
  fillPolys(g, bm.land, v, c.land);
  fillPolys(g, bm.park, v, c.park);
  fillPolys(g, bm.water, v, c.water);
}

// ---------------------------------------------------------------- roads

// Roads are bucketed into square tiles in grid metres; each tile is one cached Path2D with its bounds, so only
// tiles on screen are stroked.
const TILE_M = 2000;
interface RoadTile { path: Path2D; x0: number; y0: number; x1: number; y1: number }
const roadTileCache = new WeakMap<Roads, Map<string, RoadTile[]>>();
function roadTiles(roads: Roads, classes: readonly number[]): RoadTile[] {
  let byGroup = roadTileCache.get(roads);
  if (!byGroup) roadTileCache.set(roads, (byGroup = new Map()));
  const key = classes.join(",");
  let tiles = byGroup.get(key);
  if (tiles) return tiles;
  const want = new Uint8Array(8);
  for (const c of classes) want[c] = 1;
  const p = roads.pts;
  const map = new Map<number, RoadTile>();
  for (let s = 0; s < roads.segCount; s++) {
    if (!want[roads.segClass[s]!]) continue;
    const a = roads.segPtStart[s]!, b = roads.segPtStart[s + 1]!;
    const id = Math.floor(p[2 * a]! / TILE_M) * 4096 + Math.floor(p[2 * a + 1]! / TILE_M);
    let t = map.get(id);
    if (!t) map.set(id, (t = { path: new Path2D(), x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }));
    t.path.moveTo(p[2 * a]!, p[2 * a + 1]!);
    for (let k = a; k < b; k++) {
      const x = p[2 * k]!, y = p[2 * k + 1]!;
      if (k > a) t.path.lineTo(x, y);
      if (x < t.x0) t.x0 = x;
      if (x > t.x1) t.x1 = x;
      if (y < t.y0) t.y0 = y;
      if (y > t.y1) t.y1 = y;
    }
  }
  tiles = [...map.values()];
  byGroup.set(key, tiles);
  return tiles;
}

/** `widthScale` grows lines when zoomed in; `widths` overrides the per-group widths (used by the close-up). */
export function drawRoads(
  g: CanvasRenderingContext2D,
  roads: Roads,
  v: View,
  w: number,
  h: number,
  st: RoadStyle,
  widthScale: number,
  widths?: Record<string, number>,
) {
  g.save();
  g.transform(v.s, 0, 0, v.s, v.ox, v.oy);
  g.lineCap = "round";
  g.lineJoin = "round";
  const pad = 8 / v.s; // px margin, in metres
  const vx0 = -v.ox / v.s - pad, vy0 = -v.oy / v.s - pad, vx1 = (w - v.ox) / v.s + pad, vy1 = (h - v.oy) / v.s + pad;
  for (const grp of ROAD_GROUPS) {
    const tiles = roadTiles(roads, grp.classes).filter((t) => t.x1 >= vx0 && t.x0 <= vx1 && t.y1 >= vy0 && t.y0 <= vy1);
    const lw = widths ? widths[grp.id]! : (grp.fast ? st.fLW : st.rLW) * grp.mult * widthScale;
    if (st.casing) {
      g.strokeStyle = st.casing;
      g.lineWidth = (lw + (grp.fast ? 1.4 : 1)) / v.s;
      for (const t of tiles) g.stroke(t.path);
    }
    g.strokeStyle = grp.fast ? st.fast : st.road;
    g.lineWidth = lw / v.s;
    for (const t of tiles) g.stroke(t.path);
  }
  g.restore();
}

// ---------------------------------------------------------------- exploring
/** Strokes events [from, to) in each friend's colour, one batched path per friend. */
export function drawExplore(
  g: CanvasRenderingContext2D,
  roads: Roads,
  v: View,
  ev: SearchEvents,
  from: number,
  to: number,
  colors: string[],
  alpha: number,
  lw: number,
) {
  // Built in grid metres; the full set (from 0) is cached per result, so a pan/zoom redraw is just strokes.
  let paths: (Path2D | null)[] | undefined;
  const hit = from === 0 ? exploreCache.get(ev) : undefined;
  if (hit && hit.to === to && hit.paths.length === colors.length) paths = hit.paths;
  else {
    paths = colors.map(() => null);
    for (let k = from; k < to; k++) {
      const f = ev.friend[k]!;
      const p = (paths[f] ??= new Path2D());
      addSegGrid(p, roads, ev.seg[k]! & SEG_ID_MASK);
    }
    if (from === 0) exploreCache.set(ev, { to, paths });
  }
  g.save();
  g.transform(v.s, 0, 0, v.s, v.ox, v.oy);
  g.lineCap = "round";
  g.lineJoin = "round";
  g.globalAlpha = alpha;
  g.lineWidth = lw / v.s;
  paths.forEach((p, i) => {
    if (!p) return;
    g.strokeStyle = colors[i]!;
    g.stroke(p);
  });
  g.restore();
}

const exploreCache = new WeakMap<SearchEvents, { to: number; paths: (Path2D | null)[] }>();
function addSegGrid(path: Path2D, roads: Roads, seg: number) {
  const a = roads.segPtStart[seg]!, b = roads.segPtStart[seg + 1]!, p = roads.pts;
  path.moveTo(p[2 * a]!, p[2 * a + 1]!);
  for (let k = a + 1; k < b; k++) path.lineTo(p[2 * k]!, p[2 * k + 1]!);
}

// ---------------------------------------------------------------- routes
function segScreenPts(roads: Roads, seg: number, v: View): number[] {
  const a = roads.segPtStart[seg]!, b = roads.segPtStart[seg + 1]!, out: number[] = [];
  for (let k = a; k < b; k++) out.push(roads.pts[2 * k]! * v.s + v.ox, roads.pts[2 * k + 1]! * v.s + v.oy);
  return out;
}

/**
 * Shift a polyline sideways, each vertex by its own amount (px, + = left of travel), using mitred normals
 * (clamped at sharp corners). A change of amount between two vertices becomes a short diagonal: a lane change.
 */
function offsetVar(pts: number[], offs: number[]): number[] {
  const n = pts.length / 2, out: number[] = [];
  if (n < 2) return pts.slice();
  const nrm = (i: number): [number, number] => {
    const dx = pts[2 * i + 2]! - pts[2 * i]!, dy = pts[2 * i + 3]! - pts[2 * i + 1]!, L = Math.hypot(dx, dy) || 1;
    return [dy / L, -dx / L]; // left of travel on a y-down canvas
  };
  for (let i = 0; i < n; i++) {
    const off = offs[i]!;
    if (off === 0) { out.push(pts[2 * i]!, pts[2 * i + 1]!); continue; }
    const a = i > 0 ? nrm(i - 1) : nrm(0), b = i < n - 1 ? nrm(i) : nrm(n - 2);
    let nx = a[0] + b[0], ny = a[1] + b[1];
    const L = Math.hypot(nx, ny) || 1;
    nx /= L;
    ny /= L;
    const k = 1 / Math.max(0.5, nx * a[0] + ny * a[1]);
    out.push(pts[2 * i]! + nx * off * k, pts[2 * i + 1]! + ny * off * k);
  }
  return out;
}

function poly(g: CanvasRenderingContext2D, pts: number[]) {
  g.beginPath();
  g.moveTo(pts[0]!, pts[1]!);
  for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i]!, pts[i + 1]!);
  g.stroke();
}

/**
 * Routes that share a road are drawn side by side (like lines on a transit map), so none hides another.
 * Each trip is one continuous line in travel order, and each friend keeps the same lane on a shared stretch:
 * lanes are ranked by friend number and measured from the travel direction of the lowest-numbered friend on
 * that road, so lines never swap sides from one road piece to the next. Halo pass first, then colours.
 * `frac` (0..1) draws only the first part of every trip.
 */
export function strokeRoutes(
  g: CanvasRenderingContext2D,
  roads: Roads,
  v: View,
  trips: { friend: number; segs: Uint32Array }[],
  colors: string[],
  lw: number,
  haloW: number,
  haloCol: string,
  frac: number,
) {
  // who uses each road piece, and which way the lowest-numbered of them drives it
  const use = new Map<number, { users: number[]; rev: boolean }>();
  for (const t of trips) {
    for (let k = 0; k < t.segs.length; k++) {
      const s = t.segs[k]! >>> 0, id = s & SEG_ID_MASK, rev = (s & SEG_DIR_BIT) !== 0;
      const u = use.get(id);
      if (!u) use.set(id, { users: [t.friend], rev });
      else if (!u.users.includes(t.friend)) {
        u.users.push(t.friend);
        if (t.friend < Math.min(...u.users.slice(0, -1))) u.rev = rev;
      }
    }
  }
  for (const u of use.values()) u.users.sort((a, b) => a - b);

  const lines: { friend: number; pts: number[] }[] = [];
  for (const t of trips) {
    const upto = Math.min(t.segs.length, Math.max(1, Math.ceil(t.segs.length * frac)));
    const pts: number[] = [], offs: number[] = [];
    for (let k = 0; k < upto; k++) {
      const s = t.segs[k]! >>> 0, id = s & SEG_ID_MASK, rev = (s & SEG_DIR_BIT) !== 0;
      const u = use.get(id)!;
      const lane = (u.users.indexOf(t.friend) - (u.users.length - 1) / 2) * lw;
      const off = rev === u.rev ? lane : -lane; // same side of the road as the reference driver
      let sp = segScreenPts(roads, id, v);
      if (rev) {
        const r: number[] = [];
        for (let i = sp.length - 2; i >= 0; i -= 2) r.push(sp[i]!, sp[i + 1]!);
        sp = r;
      }
      for (let i = 0; i < sp.length; i += 2) {
        // the shared joint vertex: keep one copy, it takes the new piece's lane
        if (i === 0 && pts.length && Math.abs(pts[pts.length - 2]! - sp[0]!) < 0.01 && Math.abs(pts[pts.length - 1]! - sp[1]!) < 0.01) {
          offs[offs.length - 1] = off;
          continue;
        }
        pts.push(sp[i]!, sp[i + 1]!);
        offs.push(off);
      }
    }
    if (pts.length >= 4) lines.push({ friend: t.friend, pts: offsetVar(pts, offs) });
  }
  g.lineCap = "round";
  g.lineJoin = "round";
  g.strokeStyle = haloCol;
  g.lineWidth = lw + haloW;
  for (const l of lines) poly(g, l.pts);
  g.lineWidth = lw;
  for (const l of lines) {
    g.strokeStyle = colors[l.friend]!;
    poly(g, l.pts);
  }
}

/** Dashed connector from a friend's real address to the road node they were snapped to. */
export function drawLinks(g: CanvasRenderingContext2D, v: View, links: { x1: number; y1: number; x2: number; y2: number; color: string }[]) {
  g.save();
  g.setLineDash([3, 3]);
  g.lineWidth = 1.2;
  for (const l of links) {
    g.strokeStyle = l.color;
    g.beginPath();
    g.moveTo(l.x1 * v.s + v.ox, l.y1 * v.s + v.oy);
    g.lineTo(l.x2 * v.s + v.ox, l.y2 * v.s + v.oy);
    g.stroke();
  }
  g.restore();
}
