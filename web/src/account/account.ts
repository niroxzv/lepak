import { create } from "zustand";
import type { Friend as ApiFriend, Group, MeResponse, MemberInput, Place } from "@shared/api.ts";
import { DEFAULT_VENUE_CATEGORIES } from "@shared/data-files.ts";
import { ApiFailure } from "../lib/api.ts";
import { copy, makeFriend, replaceGroup, shareHooks, toast } from "../state/actions.ts";
import { get as getApp, useStore } from "../state/store.ts";
import type { Friend, PlaceRef } from "../state/store.ts";
import * as api from "./api.ts";
import { forgetGoogle } from "./google.ts";

export type Sheet = null | "signin" | "menu";

interface AccountState {
  me: MeResponse | null;
  checked: boolean; // GET /api/me answered
  friends: ApiFriend[];
  groupId: string | null; // the saved group the panel is showing
  groupName: string | null;
  guestCode: string | null;
  saving: boolean;
  sheet: Sheet;
  signInNote: string | null; // why the sign-in sheet opened (friend links)
}

export const useAccount = create<AccountState>(() => ({
  me: null, checked: false, friends: [], groupId: null, groupName: null, guestCode: null, saving: false, sheet: null, signInNote: null,
}));
const acc = useAccount.getState;
const setAcc = useAccount.setState;

const OPEN_KEY = "lepak-open-group";
const store = {
  read: () => { try { return localStorage.getItem(OPEN_KEY); } catch { return null; } },
  write: (id: string | null) => { try { if (id) localStorage.setItem(OPEN_KEY, id); else localStorage.removeItem(OPEN_KEY); } catch { /* blocked */ } },
};

export const firstName = (name: string) => (name.trim().split(/\s+/)[0] ?? "Me").slice(0, 14);
export const openSheet = (sheet: Sheet, signInNote: string | null = null) => setAcc({ sheet, signInNote });

let afterSignIn: (() => void) | null = null;

// ---------------------------------------------------------------- start, sign in, sign out
let started = false;
export async function startAccount() {
  if (started) return;
  started = true;
  shareHooks.invite = null;
  useStore.subscribe(onAppChange);
  window.addEventListener("focus", () => void refresh());
  window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 30_000);
  try {
    const me = await api.getMe();
    setAcc({ me, checked: true });
    await onSignedIn();
  } catch {
    setAcc({ checked: true });
  }
  const run = afterSignIn;
  if (!acc().me && run) openSheet("signin", acc().signInNote);
}

/** Runs `fn` now if signed in, else after the next sign-in (the sheet opens with `note`). */
export function whenSignedIn(fn: () => void, note: string) {
  if (acc().me) return fn();
  afterSignIn = fn;
  if (acc().checked) openSheet("signin", note);
  else setAcc({ signInNote: note });
}

export async function handleCredential(credential: string) {
  try {
    const me = await api.signInGoogle(credential);
    setAcc({ me, sheet: null, signInNote: null });
    toast(`Hi ${firstName(me.user.name)}! Your groups now save on their own`, false, 2600);
    await onSignedIn();
  } catch (e) {
    toast(e instanceof ApiFailure && e.code === "not_configured" ? "Sign-in isn't set up yet" : "Couldn't sign in. Try again");
  }
}

async function onSignedIn() {
  shareHooks.invite = invite;
  void loadFriends();
  // a shared #g= link starts a fresh group instead of reopening the saved one
  const fromHash = location.hash.startsWith("#g=");
  if (fromHash) store.write(null);
  const open = fromHash ? null : store.read();
  if (open) await openGroup(open, true);
  if (!acc().groupId) ensureYouRow();
  const fn = afterSignIn;
  afterSignIn = null;
  fn?.();
}

/** Deletes the account and everything saved with it, then signs out locally. */
export async function doDeleteAccount() {
  try {
    await api.deleteAccount();
  } catch {
    toast("Couldn't delete your account. Try again.");
    return;
  }
  await doSignOut(true);
  toast("Your account and saved groups are deleted");
}

export async function doSignOut(deleted = false) {
  setAcc({ sheet: null });
  if (!deleted) try { await api.signOut(); } catch { /* the cookie may already be gone */ }
  forgetGoogle();
  shareHooks.invite = null;
  store.write(null);
  clearTimeout(saveTimer);
  setAcc({ me: null, friends: [], groupId: null, groupName: null, guestCode: null });
  useStore.setState({ friends: getApp().friends.map(({ mid: _m, userId: _u, source: _s, ...f }) => f) });
  if (!deleted) toast("Signed out");
}

export async function loadFriends() {
  try { setAcc({ friends: await api.listFriends() }); } catch { /* keep what we have */ }
}

// ---------------------------------------------------------------- home and the "You" row
const asRef = (p: Place): PlaceRef => ({ label: p.label, lat: p.lat, lon: p.lon, source: "search" });

/** The "You" row's place is your home: remember it so new groups start with it. */
async function syncHome(place: PlaceRef) {
  const h = acc().me?.home;
  if (h && h.lat === place.lat && h.lon === place.lon) return;
  try { setAcc({ me: await api.putHome({ label: place.label.slice(0, 80), lat: place.lat, lon: place.lon }) }); } catch { /* try again next change */ }
}

export async function setHome(place: PlaceRef): Promise<boolean> {
  try {
    const me = await api.putHome({ label: place.label.slice(0, 80), lat: place.lat, lon: place.lon });
    setAcc({ me, sheet: null });
    toast("Home saved");
    ensureYouRow(true);
    return true;
  } catch (e) {
    toast(e instanceof ApiFailure && e.code === "bad_request" ? "Pick a place in Singapore" : "Couldn't save your home");
    return false;
  }
}

/** Signed in with a home: the first row is "You". `moved`: the home just changed, so update the row's place too. */
function ensureYouRow(moved = false) {
  const me = acc().me;
  if (!me) return;
  const rows = getApp().friends;
  const mine = rows.find((f) => f.userId === me.user.id);
  if (mine) {
    if (me.home && (moved || !mine.place)) replaceGroup(rows.map((f) => (f === mine ? { ...f, place: asRef(me.home!), snap: null } : f)));
    return;
  }
  const you = makeFriend("You", me.home ? asRef(me.home) : null, { userId: me.user.id, source: "owner" });
  replaceGroup(rows.length < 6 ? [you, ...rows] : [you, ...rows.slice(1)]);
}

// ---------------------------------------------------------------- saving the group
let saveTimer = 0;
let saving: Promise<void> = Promise.resolve();
let inFlight = 0;
let lastSig = "";

function inputs(rows: Friend[]): MemberInput[] {
  const meId = acc().me?.user.id;
  return rows.filter((f) => f.place).map((f) =>
    f.source === "guest" && f.mid
      ? { id: f.mid }
      : {
          ...(f.mid ? { id: f.mid } : {}),
          name: (f.userId && f.userId === meId ? firstName(acc().me!.user.name) : f.name.trim() || "Friend").slice(0, 14),
          label: f.place!.label.slice(0, 80),
          lat: f.place!.lat,
          lon: f.place!.lon,
          userId: f.userId ?? null,
        });
}
const sig = (rows: Friend[], kinds: readonly string[]) =>
  JSON.stringify([kinds, inputs(rows).map(({ id, ...m }) => ("name" in m ? m : id))]);
const kindsToSave = () => (getApp().kinds.length ? getApp().kinds : [...DEFAULT_VENUE_CATEGORIES]);
export function groupName(rows: Friend[]): string {
  const meId = acc().me?.user.id;
  const names = rows.filter((f) => f.place && !(meId && f.userId === meId)).map((f) => f.name.trim()).filter(Boolean);
  if (!names.length) return "New group";
  let out = names[0]!;
  for (let i = 1; i < names.length; i++) {
    const next = `${out}, ${names[i]}`;
    if (next.length > 30) return `${out} and ${names.length - i} more`;
    out = next;
  }
  return out;
}

function onAppChange(s: ReturnType<typeof getApp>, prev: ReturnType<typeof getApp>) {
  const me = acc().me;
  if (!me) return;
  if (s.friends !== prev.friends) {
    const mine = s.friends.find((f) => f.userId === me.user.id);
    if (mine?.place) void syncHome(mine.place);
  }
  if (s.runId !== prev.runId && !acc().groupId) return void save();
  const worthSaving = acc().groupId || (!s.demo && s.friends.filter((f) => f.place).length >= 2);
  if ((s.friends !== prev.friends || s.kinds !== prev.kinds) && worthSaving && sig(s.friends, s.kinds) !== lastSig) {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void save(), 1200);
  }
}

/** Create the group (first Find our spot or invite) or PATCH it. Calls run one after another. */
export function save(): Promise<void> {
  clearTimeout(saveTimer);
  saveTimer = 0;
  inFlight++;
  saving = saving.then(async () => {
    if (!acc().me) return;
    const rows = getApp().friends;
    const body = { name: groupName(rows), kinds: kindsToSave(), members: inputs(rows) };
    const s = sig(rows, getApp().kinds);
    const id = acc().groupId;
    setAcc({ saving: true });
    try {
      const g = id ? await api.patchGroup(id, body) : await api.createGroup(body);
      lastSig = s;
      setAcc({ groupId: g.id, groupName: g.name, guestCode: g.guestCode });
      store.write(g.id);
      takeIds(g);
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 404 && id) {
        setAcc({ groupId: null, groupName: null, guestCode: null });
        store.write(null);
      } else if (e instanceof ApiFailure && e.code === "too_many_groups") toast("You have 50 saved groups. Delete one from your group list");
      else toast("Couldn't save your group");
    } finally {
      setAcc({ saving: false });
    }
  }).finally(() => { inFlight--; });
  return saving;
}

/** After a save, give new local rows the server's member ids (matched by place). */
function takeIds(g: Group) {
  const used = new Set(getApp().friends.map((f) => f.mid).filter(Boolean));
  const rows = getApp().friends.map((f) => {
    if (f.mid || !f.place) return f;
    const m = g.members.find((x) => !used.has(x.id) && x.label === f.place!.label.slice(0, 80) && Math.abs(x.lat - f.place!.lat) < 1e-6 && Math.abs(x.lon - f.place!.lon) < 1e-6);
    if (!m) return f;
    used.add(m.id);
    return { ...f, mid: m.id, source: m.source };
  });
  if (rows.some((r, i) => r !== getApp().friends[i])) useStore.setState({ friends: rows });
}

// ---------------------------------------------------------------- opening and refreshing
function rowsFrom(g: Group): Friend[] {
  const meId = acc().me?.user.id;
  const local = getApp().friends;
  const rows = g.members.map((m) => {
    const old = local.find((f) => f.mid === m.id);
    const name = m.userId && m.userId === meId ? "You" : m.name;
    if (old && old.place && old.place.lat === m.lat && old.place.lon === m.lon) return { ...old, name, source: m.source, userId: m.userId };
    return makeFriend(name, { label: m.label, lat: m.lat, lon: m.lon, source: "search" }, { mid: m.id, userId: m.userId, source: m.source });
  });
  return rows;
}

function show(g: Group, keepUnplaced: boolean) {
  const rows = rowsFrom(g);
  const extra = keepUnplaced ? getApp().friends.filter((f) => !f.place && !f.mid) : [];
  const all = [...rows, ...extra].slice(0, 6);
  lastSig = sig(all, g.kinds);
  replaceGroup(all, g.kinds);
}

export async function openGroup(id: string, quiet = false) {
  try {
    const g = await api.getGroup(id);
    clearTimeout(saveTimer);
    setAcc({ groupId: g.id, groupName: g.name, guestCode: g.guestCode, sheet: null });
    store.write(g.id);
    show(g, false);
  } catch {
    store.write(null);
    if (!quiet) toast("That group isn't there any more");
  }
}

export function newGroup() {
  clearTimeout(saveTimer);
  setAcc({ groupId: null, groupName: null, guestCode: null, sheet: null });
  store.write(null);
  lastSig = "";
  const me = acc().me;
  replaceGroup(me ? [makeFriend("You", me.home ? asRef(me.home) : null, { userId: me.user.id, source: "owner" })] : []);
}

/** Owner side: pick up guests who joined by link. Skipped while a local change is waiting to be saved. */
export async function refresh() {
  const id = acc().groupId;
  if (!id || !acc().me || saveTimer || inFlight) return;
  if (sig(getApp().friends, getApp().kinds) !== lastSig) return;
  let g: Group;
  try { g = await api.getGroup(id); } catch (e) {
    if (e instanceof ApiFailure && e.status === 404) { setAcc({ groupId: null, groupName: null, guestCode: null }); store.write(null); }
    return;
  }
  if (acc().groupId !== id || saveTimer || inFlight || sig(getApp().friends, getApp().kinds) !== lastSig) return;
  const key = (xs: { id?: string; label: string; lat: number; lon: number }[]) => xs.map((m) => `${m.id}|${m.label}|${m.lat}|${m.lon}`).join(";");
  const mine = getApp().friends.filter((f) => f.mid && f.place).map((f) => ({ id: f.mid, ...f.place! }));
  if (key(mine) === key(g.members) && JSON.stringify(g.kinds) === JSON.stringify(kindsToSave())) return;
  const before = new Set(mine.map((m) => m.id));
  const joined = g.members.filter((m) => m.source === "guest" && !before.has(m.id));
  setAcc({ guestCode: g.guestCode });
  show(g, true);
  if (joined.length) toast(joined.length === 1 ? `${joined[0]!.name} joined your group` : `${joined.length} friends joined your group`);
}

export async function removeSavedGroup(id: string) {
  try {
    await api.deleteGroup(id);
    if (acc().groupId === id) { setAcc({ groupId: null, groupName: null, guestCode: null }); store.write(null); }
    return true;
  } catch {
    toast("Couldn't delete that group");
    return false;
  }
}

// ---------------------------------------------------------------- links
/** "Send a link": friends type their own name and place. Needs an account, because the group lives on the server. */
export function inviteByLink() {
  whenSignedIn(() => void invite(), "Sign in to send a link");
}

async function invite() {
  await save();
  const code = acc().guestCode;
  if (!code) return;
  void copy(`${location.origin}/join/${code}`, "Link copied. Send it to your friends so they can add themselves", 3200);
}

export async function copyFriendLink() {
  setAcc({ sheet: null });
  try {
    const { code } = await api.friendCode();
    void copy(`${location.origin}/friend/${code}`, "Friend link copied. Send it to a friend", 3200);
  } catch {
    toast("Couldn't make your friend link");
  }
}

export function acceptFriendLink(code: string) {
  whenSignedIn(async () => {
    history.replaceState(null, "", "/");
    try {
      const r = await api.acceptFriend(code);
      if (r.friend) {
        toast(`You and ${r.friend.name} are now friends`, false, 3200);
        void loadFriends();
      } else toast("That's your own friend link");
    } catch (e) {
      toast(e instanceof ApiFailure && e.status === 404 ? "That friend link doesn't work any more" : "Couldn't add that friend");
    }
  }, "Sign in to become friends on lepak");
}
