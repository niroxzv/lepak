import type { VenueCategory } from "@shared/data-files.ts";
import { VENUE_CATEGORIES } from "@shared/data-files.ts";
import { xyToLonLat } from "@shared/graph-format.ts";
import type { ResultMsg } from "@shared/protocol.ts";
import { EngineClient } from "../engine/client.ts";
import { findManifest, loadData } from "../data/loadData.ts";
import { checkHealth } from "../lib/api.ts";
import { inAnyPolygon } from "../lib/geo.ts";
import { openUrl } from "../lib/google.ts";
import { nearestPlace } from "../lib/places.ts";
import { decodeGroup, shareUrl } from "../lib/share.ts";
import type { Theme } from "../theme/mapTheme.ts";
import { get, set, useStore } from "./store.ts";
import type { AppState, Friend, PlaceRef, ResultView } from "./store.ts";

let engine: EngineClient | null = null;
let runToken = 0;
let cancelSearch: (() => void) | null = null;
let toastTimer = 0;
let nextId = 1;
const newId = () => `f${nextId++}`;

// ---------------------------------------------------------------- toast
export function toast(text: string, sticky = false, ms = 1700) {
  clearTimeout(toastTimer);
  set({ toast: { text, sticky } });
  if (!sticky) toastTimer = window.setTimeout(() => clearToast(), ms);
}
export function clearToast() {
  clearTimeout(toastTimer);
  const s = get();
  const placing = s.friends.find((f) => f.id === s.placingFriendId);
  set({ toast: placing ? { text: `Tap the map where ${placing.name} lives`, sticky: true } : null });
}

// ---------------------------------------------------------------- defaults and persistence
const area = (label: string, lat: number, lon: number): PlaceRef => ({ label, lat, lon, source: "area" });
const DEMO: [string, PlaceRef][] = [
  ["Jun", area("Jurong East", 1.3331, 103.7423)],
  ["Mei", area("Woodlands", 1.437, 103.7865)],
  ["Arif", area("Tampines", 1.3496, 103.9568)],
  ["Kavya", area("Queenstown", 1.2942, 103.7861)],
];
const SPARE: PlaceRef[] = [
  area("Bishan", 1.3508, 103.8485), area("Bedok", 1.324, 103.93), area("Clementi", 1.3151, 103.7645), area("Punggol", 1.4043, 103.9022),
  area("Bukit Batok", 1.349, 103.7496), area("Serangoon", 1.3554, 103.8679), area("Toa Payoh", 1.3343, 103.8563), area("Bukit Timah", 1.3294, 103.8021),
];
const SPARE_NAMES = ["Hui Min", "Danish", "Wei Jie", "Nurul", "Ravi", "Sofia"];

const mk = (name: string, place: PlaceRef | null, extra: Partial<Friend> = {}): Friend => ({ id: newId(), name, place, snap: null, ...extra });
export const makeFriend = mk;

function persist() {
  const s = get();
  try {
    localStorage.setItem(
      "lepak-group",
      JSON.stringify({ rule: s.rule, kinds: s.kinds, friends: s.friends.map((f) => ({ name: f.name, place: f.place, ...(f.userId ? { userId: f.userId } : {}) })) }),
    );
  } catch { /* storage blocked */ }
}

function loadSaved(): { rule: "fair" | "total"; kinds: VenueCategory[]; friends: Friend[] } | null {
  try {
    const raw = localStorage.getItem("lepak-group");
    if (!raw) return null;
    const p = JSON.parse(raw) as { rule?: string; kinds?: unknown; friends?: { name?: unknown; place?: PlaceRef | null; userId?: unknown }[] };
    if (!Array.isArray(p.friends) || p.friends.length > 6) return null;
    const friends = p.friends.map((f) => mk(String(f.name ?? "Friend").slice(0, 14), f.place && Number.isFinite(f.place.lat) && Number.isFinite(f.place.lon) ? f.place : null, typeof f.userId === "string" ? { userId: f.userId } : {}));
    const kinds = Array.isArray(p.kinds) ? (p.kinds.filter((k) => (VENUE_CATEGORIES as readonly string[]).includes(k as string)) as VenueCategory[]) : get().kinds;
    return { rule: p.rule === "total" ? "total" : "fair", kinds, friends };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- startup
// A saved group's run on page load: just the animation, like the example (no card popping up).
let quiet = false;
let quietRun = -1;
export const isLoadRun = (runId: number) => runId === quietRun;

export async function init(opts: { guest?: boolean } = {}) {
  const hashGroup = opts.guest ? null : decodeGroup(location.hash);
  const saved = loadSaved();
  let auto = false;
  if (hashGroup) {
    set({ rule: "fair", kinds: hashGroup.kinds ?? saved?.kinds ?? get().kinds, friends: hashGroup.friends.map((f) => mk(f.name, { label: f.label, lat: f.lat, lon: f.lon, source: "search" })) });
    auto = true;
  } else if (opts.guest) {
    // guest page: map only, no rows
  } else if (saved && saved.friends.length >= 2 && saved.friends.every((f) => f.place)) {
    // a saved group that can run: open on its own result, animation included
    set({ rule: saved.rule, kinds: saved.kinds, friends: saved.friends });
    auto = true;
    quiet = true;
  } else {
    // first visit, or a saved group too small to run: the example animation
    set({ friends: DEMO.map(([n, p]) => mk(n, p)), demo: true });
    auto = true;
  }
  void checkHealth().then((address) => set({ address }));
  try {
    const found = await findManifest();
    const f = found.manifest.files;
    const total = f.roads.bytes + f.basemap.bytes + f.places.bytes + f.graph.bytes + f.venues.bytes;
    let got = 0;
    const bump = (n: number) => {
      got += n;
      set({ loadPct: Math.min(99, Math.round((got / total) * 100)) });
    };
    engine = new EngineClient(found.base + f.graph.path, found.base + f.venues.path);
    const [data] = await Promise.all([
      loadData(found, bump),
      engine.ready().then(() => bump(f.graph.bytes + f.venues.bytes)),
    ]);
    set({ data, engineReady: true, loadPct: 100, phase: "idle" });
    if (auto) {
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      const token = runToken;
      window.setTimeout(() => {
        // skip if the user already started something (a run, a reset, or picking a place on the map)
        if (token === runToken && !get().placingFriendId) {
          if (quiet) quietRun = get().runId + 1;
          void run();
        }
      }, reduced ? 0 : 700);
    }
  } catch (e) {
    set({ phase: "error", error: e instanceof Error ? e.message : String(e) });
  }
}

// ---------------------------------------------------------------- guest view
/** A guest who joined sees the whole group and the same search. Not persisted: the guest's own saved group stays as it was. */
export function showGuestGroup(members: { name: string; label: string; lat: number; lon: number }[], kinds: VenueCategory[]) {
  resetResult();
  set({ rule: "fair", kinds, demo: false, friends: members.map((m) => mk(m.name, { label: m.label, lat: m.lat, lon: m.lon, source: "search" })) });
  if (members.length < 2) return;
  if (get().engineReady) { void run(); return; }
  const off = useStore.subscribe((s) => { if (s.engineReady) { off(); void run(); } });
}

// ---------------------------------------------------------------- theme
export function toggleTheme() {
  const t: Theme = get().theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem("lepak-theme", t); } catch { /* ignore */ }
  set({ theme: t });
}

// ---------------------------------------------------------------- group editing (every edit clears the result)
export function resetResult() {
  runToken++;
  cancelSearch?.();
  cancelSearch = null;
  const s = get();
  set({ result: null, cardOpen: false, phase: s.phase === "loading" || s.phase === "error" ? s.phase : s.placingFriendId ? "placing" : "idle" });
}

function edit(patch: Partial<AppState>) {
  resetResult();
  if (patch.friends) patch = { ...patch, demo: false };
  set(patch);
  persist();
}

export function renameFriend(id: string, name: string) {
  set({ friends: get().friends.map((f) => (f.id === id ? { ...f, name: name.slice(0, 14) } : f)), demo: false });
  persist();
}

export function addFriend() {
  const s = get();
  if (s.friends.length >= 6) return;
  const taken = new Set(s.friends.map((f) => f.place?.label));
  const free = SPARE.filter((p) => !taken.has(p.label));
  const pick = free[Math.floor(Math.random() * free.length)] ?? SPARE[0]!;
  edit({ friends: [...s.friends, mk(SPARE_NAMES[s.friends.length % SPARE_NAMES.length]!, pick)] });
}

/** A row with a known name (a friend's account, "You"); place may be null. */
export function addPerson(name: string, place: PlaceRef | null, extra: Partial<Friend> = {}) {
  const s = get();
  if (s.friends.length >= 6) return;
  edit({ friends: [...s.friends, mk(name, place, extra)] });
}

/** Swap in a whole group (a saved group, a refetch with new guests). 0..6 rows. */
export function replaceGroup(friends: Friend[], kinds?: VenueCategory[]) {
  if (get().placingFriendId) stopPlacing();
  const rows = friends.slice(0, 6);
  edit({ friends: rows, ...(kinds ? { kinds } : {}) });
}

export function removeFriend(id: string) {
  const s = get();
  if (s.placingFriendId === id) stopPlacing();
  edit({ friends: s.friends.filter((f) => f.id !== id) });
}

/** Everyone out: a clean slate. */
export function clearFriends() {
  if (get().placingFriendId) stopPlacing();
  edit({ friends: [] });
}

export function setRule(rule: "fair" | "total") {
  if (rule !== get().rule) edit({ rule });
}

export function toggleKind(k: VenueCategory) {
  const s = get();
  const kinds = s.kinds.includes(k) ? s.kinds.filter((x) => x !== k) : VENUE_CATEGORIES.filter((c) => c === k || s.kinds.includes(c));
  edit({ kinds });
}

/** Snap a place through the worker and store it on the friend. Returns false (with a toast) when no road is near. */
export async function setFriendPlace(id: string, place: PlaceRef): Promise<boolean> {
  if (!engine || !get().engineReady) {
    toast("The map is still loading");
    return false;
  }
  let hit;
  try {
    [hit] = await engine.snap([{ lon: place.lon, lat: place.lat }]);
  } catch {
    toast("Couldn't place that. Try again");
    return false;
  }
  if (!hit) {
    toast("That's too far from a road");
    return false;
  }
  edit({ friends: get().friends.map((f) => (f.id === id ? { ...f, place, snap: hit } : f)) });
  return true;
}

// ---------------------------------------------------------------- pick on map
export function startPlacing(id: string) {
  const f = get().friends.find((x) => x.id === id);
  if (!f) return;
  resetResult();
  set({ placingFriendId: id, phase: "placing" });
  toast(`Tap the map where ${f.name} lives`, true);
}
export function stopPlacing() {
  const phase = get().phase;
  set({ placingFriendId: null, toast: null, phase: phase === "placing" ? "idle" : phase });
}

/** A tap on the map while placing; x/y are grid metres. */
export async function pickOnMap(x: number, y: number) {
  const s = get();
  const id = s.placingFriendId;
  if (!id || !s.data) return;
  if (!inAnyPolygon(x, y, s.data.basemap.land)) {
    toast("That's the sea. Tap somewhere on land.");
    return;
  }
  const [lon, lat] = xyToLonLat(x, y);
  const near = nearestPlace(s.data.places, x, y);
  const ok = await setFriendPlace(id, { label: near?.name ?? "Picked on map", lon, lat, source: "map" });
  if (ok) stopPlacing();
}

// ---------------------------------------------------------------- the run
function derive(msg: ResultMsg, kinds: VenueCategory[]): ResultView {
  const { data } = get();
  const near = data ? nearestPlace(data.places, msg.spot.x, msg.spot.y) : null;
  const maxTrip = Math.max(...msg.trips.map((t) => t.timeDs));
  const walkDs = msg.venue ? Math.max(0, msg.venue.maxDs - maxTrip) : 0;
  const min = msg.trips.map((t) => (t.timeDs + walkDs) / 600);
  return {
    msg,
    area: near?.name ?? "the middle",
    walkDs,
    tripMin: min,
    longestMin: Math.max(...min),
    gapMin: Math.max(...min) - Math.min(...min),
    totalMin: min.reduce((a, b) => a + b, 0),
    kinds,
  };
}

export async function run() {
  const s0 = get();
  if (!engine || !s0.engineReady) return;
  if (s0.placingFriendId) stopPlacing();
  resetResult();
  const token = runToken;
  if (get().friends.length < 2) return;
  const missing = get().friends.find((f) => !f.place);
  if (missing) {
    toast(missing.source === "owner" ? "Choose where you live first" : `Choose where ${missing.name} lives`);
    return;
  }
  set({ phase: "searching" });
  try {
    // snap anyone not snapped yet (restored from storage or a shared link)
    const need = get().friends.filter((f) => !f.snap);
    if (need.length) {
      const hits = await engine.snap(need.map((f) => ({ lon: f.place!.lon, lat: f.place!.lat })));
      if (token !== runToken) return;
      const bad = need.find((_, i) => !hits[i]);
      if (bad) {
        set({ phase: "idle" });
        toast(`${bad.name}'s place is too far from a road`);
        return;
      }
      set({
        friends: get().friends.map((f) => {
          const i = need.indexOf(f);
          return i < 0 ? f : { ...f, snap: hits[i] ?? null };
        }),
      });
    }
    const st = get();
    const search = engine.search({
      rule: st.rule,
      sources: st.friends.map((f) => [{ node: f.snap!.node, offsetDs: 0 }]),
      baseline: true,
      venueCategories: st.kinds,
    });
    cancelSearch = search.cancel;
    const msg = await search.promise;
    if (token !== runToken) return;
    cancelSearch = null;
    set({ result: derive(msg, st.kinds), phase: "animating", runId: get().runId + 1 });
  } catch (e) {
    if (token !== runToken) return;
    set({ phase: "idle" });
    toast(e instanceof Error ? e.message : "The search failed");
  }
}

/** Called by the map when the routes have finished drawing. */
export function finishAnimation(runId: number) {
  if (get().runId !== runId || get().phase !== "animating") return;
  set({ phase: "done" });
  if (get().demo || runId === quietRun) return; // page load: just the animation, the spot opens from the headline
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  window.setTimeout(() => {
    if (get().runId === runId && get().phase === "done") set({ cardOpen: true });
  }, reduced ? 0 : 400);
}

export function closeCard() {
  set({ cardOpen: false });
}

export function openCard() {
  if (get().result && get().phase === "done") set({ cardOpen: true });
}

// ---------------------------------------------------------------- share and invite
export async function copy(text: string, okMsg: string, ms?: number) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg, false, ms);
  } catch {
    // Some browsers (Safari) refuse to copy after an await. Show the text so it can be copied by hand.
    window.prompt("Copy this:", text);
  }
}

/** Swappable by the account module: signed in, Share becomes "Invite" (guest link). */
export const shareHooks: { invite: (() => Promise<void>) | null } = { invite: null };

export function shareGroup() {
  if (shareHooks.invite) return void shareHooks.invite();
  const s = get();
  if (s.friends.length < 2 || s.friends.some((f) => !f.place)) return toast("Choose everyone's place first");
  const friends = s.friends.map((f) => ({ name: f.name, lat: f.place!.lat, lon: f.place!.lon, label: f.place!.label }));
  void copy(shareUrl(location.href, { rule: s.rule, friends, kinds: s.kinds }), "Link copied. Sign in to let friends add their own place", 3200);
}

export function inviteText(r: ResultView): string {
  const url = openUrl(r.msg.spot.lat, r.msg.spot.lon);
  return r.msg.venue ? `Let's lepak at ${r.msg.venue.name}, ${r.area}! ${url}` : `Let's lepak around ${r.area}! ${url}`;
}
export function copyInvite() {
  const r = get().result;
  if (r) void copy(inviteText(r), "Invite copied");
}
