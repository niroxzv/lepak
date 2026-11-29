/** Colours and sizes carried over from the approved mockup (mockup/index.html lines 222-224, 462-463). */
export type Theme = "dark" | "light";

export const PALETTE: Record<Theme, string[]> = {
  dark: ["#FF6B5E", "#5CC8FF", "#37F2A6", "#D46BFF", "#FFC94A", "#FF5FA8"],
  light: ["#EE4F3E", "#1E8FE0", "#10A36C", "#9B45E6", "#D99500", "#E2408A"],
};

export interface MapStyle {
  water: string;
  land: string;
  park: string;
  road: string;
  fast: string;
  /** road widths in CSS px at the fit-the-island zoom */
  rLW: number;
  fLW: number;
  casing: string | null;
}

export const MAP: Record<Theme, MapStyle> = {
  dark: { water: "#0B0C0E", land: "#18191C", park: "#1A211C", road: "#2A2C31", fast: "#3B3E46", rLW: 0.8, fLW: 1.8, casing: null },
  light: { water: "#CCD7E2", land: "#E9E9E6", park: "#D6E3CF", road: "#FFFFFF", fast: "#FFFFFF", rLW: 1, fLW: 2.6, casing: "#D3D3CF" },
};

/** Close-up (result card preview) colours, from the mockup's drawMini(). */
export const MINI: Record<Theme, { water: string; land: string; park: string; road: string; fast: string; casing: string | null }> = {
  dark: { water: MAP.dark.water, land: MAP.dark.land, park: MAP.dark.park, road: "#34363C", fast: "#4A4D56", casing: null },
  light: { water: "#C6D6E4", land: "#EEEEEB", park: "#D7E6D0", road: "#FFFFFF", fast: "#FFFFFF", casing: "#D5D5D0" },
};

/**
 * Road drawing groups. Motorway and trunk get the mockup's "fast" style; everything else the "road" style,
 * primary and secondary slightly heavier. Widths are multiples of the style's rLW / fLW. Tuned in C-int.
 */
export const ROAD_GROUPS = [
  { id: "minor", classes: [4, 5, 6], fast: false, mult: 1 },
  { id: "main", classes: [2, 3], fast: false, mult: 1.45 },
  { id: "fast", classes: [0, 1], fast: true, mult: 1 },
] as const;
