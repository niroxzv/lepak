/**
 * The imperative side of the map: canvases, view, zoom/pan gestures and the spreading animation.
 * Progress values live here (not in React state). React only mounts the elements and calls these.
 */
import { lonLatToXY } from "@shared/graph-format.ts";
import { MAP, PALETTE } from "../theme/mapTheme.ts";
import type { Theme } from "../theme/mapTheme.ts";
import { finishAnimation, pickOnMap } from "../state/actions.ts";
import { get, set } from "../state/store.ts";
import type { ResultView } from "../state/store.ts";
import { drawExplore, drawGround, drawLinks, drawRoads, strokeRoutes } from "./draw.ts";
import type { View } from "./draw.ts";

export interface MapEls {
  stage: HTMLElement;
  layers: HTMLElement;
  base: HTMLCanvasElement;
  explore: HTMLCanvasElement;
  route: HTMLCanvasElement;
  marks: HTMLElement;
}

/** Committed map geometry, readable by other components. */
export const mv = { w: 0, h: 0, dpr: 1, view: { s: 1, ox: 0, oy: 0 } as View, fitS: 1 };
export const TOP = 56;

let els: MapEls | null = null;
let drawn = 0; // explore events painted so far
let routeP = 0; // route progress 0..1
let raf = 0;
let gest = { k: 1, tx: 0, ty: 0 };
let commitTimer = 0;
// Underlay: the whole island drawn once at the fitted view, behind the layers. During a gesture the layers are only
// moved by a CSS transform (GPU, full frame rate); the underlay fills any edge the old bitmap doesn't cover.
let under: HTMLCanvasElement | null = null;
let underView: View = { s: 1, ox: 0, oy: 0 };
let underKey = "";
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const theme = (): Theme => get().theme;
const colors = () => PALETTE[theme()];
const ctx = (c: HTMLCanvasElement) => c.getContext("2d")!;
const widthScale = () => Math.min(4, Math.max(1, Math.sqrt(mv.view.s / mv.fitS)));

export function attach(e: MapEls | null) {
  els = e;
  under?.remove();
  under = null;
  underKey = "";
  if (e) {
    under = document.createElement("canvas");
    under.setAttribute("aria-hidden", "true");
    under.style.transformOrigin = "0 0";
    e.stage.insertBefore(under, e.layers);
    redrawAll(true);
  }
}

function drawUnder() {
  const data = get().data;
  if (!els || !under || !data) return;
  const key = `${mv.w}x${mv.h}@${mv.dpr}:${theme()}:${mv.fitS}`;
  if (key !== underKey) {
    underKey = key;
    under.width = Math.round(mv.w * mv.dpr);
    under.height = Math.round(mv.h * mv.dpr);
    const g = ctx(under);
    g.setTransform(mv.dpr, 0, 0, mv.dpr, 0, 0);
    underView = fitted();
    const m = MAP[theme()];
    els.stage.style.background = m.water; // past the underlay's edge, it's sea
    drawGround(g, data.basemap, underView, mv.w, mv.h, m);
    drawRoads(g, data.roads, underView, mv.w, mv.h, m, 1);
  }
  placeUnder();
}

function fitted(): View {
  const keep = mv.view;
  fitView();
  const f = mv.view;
  mv.view = keep;
  return f;
}

function placeUnder() {
  if (!under) return;
  const c = composed();
  const k = c.s / underView.s;
  under.style.transform = `translate(${c.ox - underView.ox * k}px,${c.oy - underView.oy * k}px) scale(${k})`;
}

// ---------------------------------------------------------------- layout and view
function sizeCanvases() {
  if (!els) return;
  mv.dpr = Math.min(window.devicePixelRatio || 1, 2);
  mv.w = els.stage.clientWidth;
  mv.h = els.stage.clientHeight;
  for (const c of [els.base, els.explore, els.route]) {
    c.width = Math.round(mv.w * mv.dpr);
    c.height = Math.round(mv.h * mv.dpr);
    ctx(c).setTransform(mv.dpr, 0, 0, mv.dpr, 0, 0);
  }
}

function fitView() {
  const data = get().data;
  if (!data) return;
  const b = data.manifest.bbox;
  const narrow = innerWidth <= 760;
  const padL = narrow ? 12 : 340;
  const padR = narrow ? 12 : mv.w >= 1100 ? 380 : 40;
  const padT = narrow ? 110 : 150;
  const padB = narrow ? innerHeight * 0.46 + 8 : 40;
  const bw = b.maxX - b.minX, bh = b.maxY - b.minY;
  const s = Math.max(0.0001, Math.min((mv.w - padL - padR) / bw, (mv.h - padT - padB) / bh));
  mv.view = {
    s,
    ox: padL + (mv.w - padL - padR - bw * s) / 2 - b.minX * s,
    oy: padT + (mv.h - padT - padB - bh * s) / 2 - b.minY * s,
  };
  mv.fitS = s;
}

export function composed(): View {
  const v = mv.view;
  return { s: v.s * gest.k, ox: v.ox * gest.k + gest.tx, oy: v.oy * gest.k + gest.ty };
}

/** Grid metres to screen px relative to the stage (committed view). */
export const toScreen = (x: number, y: number): [number, number] => [x * mv.view.s + mv.view.ox, y * mv.view.s + mv.view.oy];

// ---------------------------------------------------------------- drawing
export function drawBase() {
  const data = get().data;
  if (!els || !data) return;
  const m = MAP[theme()];
  const g = ctx(els.base);
  drawGround(g, data.basemap, mv.view, mv.w, mv.h, m);
  drawRoads(g, data.roads, mv.view, mv.w, mv.h, m, widthScale());
}

function drawExploreAll() {
  if (!els) return;
  const g = ctx(els.explore);
  g.clearRect(0, 0, mv.w, mv.h);
  const data = get().data, res = get().result;
  if (!data || !res || drawn === 0) return;
  drawExplore(g, data.roads, mv.view, res.msg.events, 0, drawn, colors(), theme() === "dark" ? 0.45 : 0.55, 0.9 * widthScale());
}

export function drawRoute() {
  if (!els) return;
  const g = ctx(els.route);
  g.clearRect(0, 0, mv.w, mv.h);
  const s = get(), data = s.data;
  if (!data) return;
  const C = colors();
  const links: Parameters<typeof drawLinks>[2] = [];
  s.friends.forEach((f, i) => {
    if (!f.place || !f.snap) return;
    const [x, y] = lonLatToXY(f.place.lon, f.place.lat);
    if (Math.hypot(x - f.snap.x, y - f.snap.y) > 30) links.push({ x1: x, y1: y, x2: f.snap.x, y2: f.snap.y, color: C[i]! });
  });
  drawLinks(g, mv.view, links);
  const res = s.result;
  if (res && routeP > 0) {
    strokeRoutes(g, data.roads, mv.view, res.msg.trips, C, 3 * Math.min(widthScale(), 2.5), 3, MAP[theme()].land, routeP);
  }
}

export function redrawAll(refit = false) {
  if (!els) return;
  clearTimeout(commitTimer);
  gest = { k: 1, tx: 0, ty: 0 };
  els.layers.style.transform = "";
  if (refit || mv.w === 0) {
    sizeCanvases();
    fitView();
  }
  drawUnder();
  drawBase();
  drawExploreAll();
  drawRoute();
  els.explore.classList.toggle("dim", routeP > 0);
  placeMarks();
  set({ viewVersion: get().viewVersion + 1 });
}

export function resetView() {
  redrawAll(true);
}

/** Positions every `.mark` (data-gx/data-gy are grid metres) with the live view. */
export function placeMarks() {
  if (!els) return;
  const v = composed();
  for (const el of Array.from(els.marks.children) as HTMLElement[]) {
    const gx = Number(el.dataset.gx), gy = Number(el.dataset.gy);
    if (Number.isNaN(gx)) continue;
    el.style.left = `${gx * v.s + v.ox}px`;
    el.style.top = `${gy * v.s + v.oy}px`;
  }
}

// ---------------------------------------------------------------- the animation
export function cancelAnimation() {
  cancelAnimationFrame(raf);
  raf = 0;
  drawn = 0;
  routeP = 0;
  if (els) {
    ctx(els.explore).clearRect(0, 0, mv.w, mv.h);
    els.explore.classList.remove("dim");
    drawRoute(); // clears the route canvas and keeps the address connectors
  }
}

/** Explore (spread from the events), then trace the routes, then tell the app it is done. */
export function startAnimation(res: ResultView, runId: number) {
  const data = get().data;
  if (!els || !data) return;
  cancelAnimation();
  const ev = res.msg.events, E = ev.count, fair = res.msg.rule === "fair";
  const t0 = performance.now();
  const D = reduced() ? 0 : Math.min(fair ? 4200 : 5600, 1400 + E * 0.3);
  const count = () => document.getElementById("cnt");
  const stepExplore = (now: number) => {
    const p = D ? Math.min(1, (now - t0) / D) : 1;
    const e = 1 - Math.pow(1 - p, 2);
    const j = Math.min(E, Math.max(1, Math.round(e * E)));
    if (els && j > drawn) {
      drawExplore(ctx(els.explore), data.roads, mv.view, ev, drawn, j, colors(), theme() === "dark" ? 0.45 : 0.55, 0.9 * widthScale());
      drawn = j;
      const c = count();
      if (c) c.textContent = ev.checked[j - 1]!.toLocaleString();
    }
    if (p < 1) raf = requestAnimationFrame(stepExplore);
    else traceRoutes(runId);
  };
  raf = requestAnimationFrame(stepExplore);
}

function traceRoutes(runId: number) {
  els?.explore.classList.add("dim");
  const t0 = performance.now(), D = reduced() ? 0 : 1000;
  const step = (now: number) => {
    const p = D ? Math.min(1, (now - t0) / D) : 1;
    routeP = 1 - Math.pow(1 - p, 3);
    drawRoute();
    if (p < 1) raf = requestAnimationFrame(step);
    else finishAnimation(runId);
  };
  raf = requestAnimationFrame(step);
}

// ---------------------------------------------------------------- gestures: wheel, drag, pinch
function applyGesture() {
  if (!els) return;
  els.layers.style.transform = `translate(${gest.tx}px,${gest.ty}px) scale(${gest.k})`;
  placeUnder();
  placeMarks();
}

/** The sharp redraw, once the gesture pauses. */
function scheduleCommit(ms: number) {
  clearTimeout(commitTimer);
  commitTimer = window.setTimeout(commit, ms);
}

function commit() {
  if (!els || (gest.k === 1 && gest.tx === 0 && gest.ty === 0)) return;
  mv.view = composed();
  gest = { k: 1, tx: 0, ty: 0 };
  els.layers.style.transform = "";
  drawBase();
  drawExploreAll();
  drawRoute();
  placeUnder();
  placeMarks();
  set({ viewVersion: get().viewVersion + 1 });
}

function zoomAbout(px: number, py: number, f: number) {
  const cur = mv.view.s * gest.k;
  const next = Math.min(mv.fitS * 80, Math.max(mv.fitS * 0.7, cur * f));
  f = next / cur;
  gest.k *= f;
  gest.tx = gest.tx * f + px * (1 - f);
  gest.ty = gest.ty * f + py * (1 - f);
}

/** Wires wheel/pointer gestures onto the stage. Returns the cleanup. */
export function bindGestures(stage: HTMLElement): () => void {
  const ptrs = new Map<number, { x: number; y: number }>();
  let start: { x: number; y: number } | null = null;
  let moved = false;
  let pinch = 0;
  const rel = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = stage.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const [x, y] = rel(e);
    zoomAbout(x, y, Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0016)));
    applyGesture();
    scheduleCommit(220);
    
  };
  const down = (e: PointerEvent) => {
    stage.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 1) {
      start = { x: e.clientX, y: e.clientY };
      moved = false;
    }
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      pinch = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      moved = true;
    }
  };
  const move = (e: PointerEvent) => {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (ptrs.size === 1) {
      if (!moved && start && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4) return;
      moved = true;
      gest.tx += dx;
      gest.ty += dy;
      applyGesture();
    } else if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      if (pinch > 0 && d > 0) {
        const [mx, my] = rel({ clientX: (a!.x + b!.x) / 2, clientY: (a!.y + b!.y) / 2 });
        zoomAbout(mx, my, d / pinch);
        gest.tx += dx / 2;
        gest.ty += dy / 2;
        applyGesture();
      }
      pinch = d;
    }
  };
  const end = (e: PointerEvent, isTap: boolean) => {
    if (!ptrs.delete(e.pointerId)) return;
    if (ptrs.size === 0) {
      if (isTap && !moved && get().placingFriendId) {
        const [x, y] = rel(e);
        const v = composed(); // includes a wheel zoom that hasn't been committed yet
        void pickOnMap((x - v.ox) / v.s, (y - v.oy) / v.s);
      }
      scheduleCommit(80);
    }
    pinch = 0;
  };
  const up = (e: PointerEvent) => end(e, true);
  const cancel = (e: PointerEvent) => end(e, false);

  stage.addEventListener("wheel", onWheel, { passive: false });
  stage.addEventListener("pointerdown", down);
  stage.addEventListener("pointermove", move);
  stage.addEventListener("pointerup", up);
  stage.addEventListener("pointercancel", cancel);
  return () => {
    stage.removeEventListener("wheel", onWheel);
    stage.removeEventListener("pointerdown", down);
    stage.removeEventListener("pointermove", move);
    stage.removeEventListener("pointerup", up);
    stage.removeEventListener("pointercancel", cancel);
  };
}

