import { create } from "zustand";
import type { VenueCategory } from "@shared/data-files.ts";
import { DEFAULT_VENUE_CATEGORIES } from "@shared/data-files.ts";
import type { ResultMsg, Rule, SnapHit } from "@shared/protocol.ts";
import type { MemberSource } from "@shared/api.ts";
import type { AddressService } from "../lib/api.ts";
import type { AppData } from "../data/loadData.ts";
import type { Theme } from "../theme/mapTheme.ts";

export type PlaceRef = { label: string; sub?: string; lon: number; lat: number; source: "search" | "map" | "area" };
/** mid/userId/source only exist for rows of a saved group (signed in): server member id, linked account, who added it. */
export type Friend = { id: string; name: string; place: PlaceRef | null; snap: SnapHit | null; mid?: string; userId?: string | null; source?: MemberSource };
export type Phase = "loading" | "idle" | "placing" | "searching" | "animating" | "done" | "error";

/** The worker's answer plus what the UI derives from it once. Minutes include the walk to the venue. */
export interface ResultView {
  msg: ResultMsg;
  area: string;
  walkDs: number;
  tripMin: number[];
  longestMin: number;
  gapMin: number;
  totalMin: number;
  kinds: VenueCategory[];
}

export interface AppState {
  theme: Theme;
  friends: Friend[];
  rule: Rule;
  kinds: VenueCategory[];
  travel: "car";
  phase: Phase;
  placingFriendId: string | null;
  data: AppData | null;
  engineReady: boolean;
  loadPct: number;
  address: AddressService;
  result: ResultView | null;
  runId: number;
  cardOpen: boolean;
  toast: { text: string; sticky: boolean } | null;
  error: string | null;
  /** bumped when the map view is committed (fit, end of a zoom or pan, resize) */
  viewVersion: number;
  /** the four example friends are showing and nobody has edited them yet */
  demo: boolean;
}

export const useStore = create<AppState>(() => ({
  theme: (document.documentElement.dataset.theme === "light" ? "light" : "dark") as Theme,
  friends: [],
  rule: "fair",
  kinds: [...DEFAULT_VENUE_CATEGORIES],
  travel: "car",
  phase: "loading",
  placingFriendId: null,
  data: null,
  engineReady: false,
  loadPct: 0,
  address: "unknown",
  demo: false,
  result: null,
  runId: 0,
  cardOpen: false,
  toast: null,
  error: null,
  viewVersion: 0,
}));

export const set = useStore.setState;
export const get = useStore.getState;
