import type { AddressHit } from "../../../shared/api.ts";

/** Singapore bounding box, a little generous. Anything outside is dropped. */
export const SG_BBOX = { minLat: 1.13, maxLat: 1.48, minLon: 103.55, maxLon: 104.12 };

const KEEP_UPPER = new Set(["mrt", "lrt", "hdb", "nus", "ntu", "smu", "sutd", "imm", "uob", "dbs", "ocbc", "jtc", "ite", "cpf", "ntuc", "sp"]);

export function titleCase(s: string): string {
  return s
    .toLowerCase()
    .replace(/[a-z0-9]+/g, (w, offset: number, whole: string) => {
      if (KEEP_UPPER.has(w)) return w.toUpperCase();
      // MRT line codes such as ns17, cc15, ew24
      if (/^[a-z]{1,3}\d{1,3}[a-z]?$/.test(w)) return w.toUpperCase();
      // "andrew's": the "s" after an apostrophe stays lower-case
      if (offset > 0 && whole[offset - 1] === "'") return w;
      // 2nd, 12th, 3rd: keep ordinal suffixes lower-case
      if (/^(st|nd|rd|th)$/.test(w) && offset > 0 && /\d/.test(whole[offset - 1] ?? "")) return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .replace(/\s+/g, " ")
    .trim();
}

function isNil(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  const s = String(v).trim();
  return s === "" || s.toUpperCase() === "NIL";
}

function str(v: unknown): string {
  return isNil(v) ? "" : String(v).trim();
}

/** One OneMap result row -> AddressHit, or null when it is unusable or outside Singapore. */
export function normaliseHit(r: Record<string, unknown>): AddressHit | null {
  const lat = Number.parseFloat(String(r.LATITUDE));
  const lon = Number.parseFloat(String(r.LONGITUDE));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < SG_BBOX.minLat || lat > SG_BBOX.maxLat || lon < SG_BBOX.minLon || lon > SG_BBOX.maxLon) return null;

  const building = str(r.BUILDING);
  const blk = str(r.BLK_NO);
  const road = str(r.ROAD_NAME);
  let label: string;
  if (building) label = titleCase(building);
  else if (road) label = titleCase(blk ? `Blk ${blk} ${road}` : road);
  else label = titleCase(str(r.SEARCHVAL) || str(r.ADDRESS));
  if (!label) return null;

  const sub = titleCase(str(r.ADDRESS) || str(r.SEARCHVAL));
  const postalRaw = str(r.POSTAL);
  const postal = /^\d{6}$/.test(postalRaw) ? postalRaw : null;
  return { label, sub, postal, lat, lon };
}

/** Collapse whitespace and case-fold. Used for validation, the upstream query and the cache key. */
export function normaliseQuery(q: string): string {
  return q.replace(/\s+/g, " ").trim().toLowerCase();
}
