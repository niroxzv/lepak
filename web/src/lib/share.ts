import type { Rule } from "@shared/protocol.ts";
import { VENUE_CATEGORIES, type VenueCategory } from "@shared/data-files.ts";

/** What the share hash carries: names and rounded places only. It is never sent to a server. */
export interface SharedFriend {
  name: string;
  lat: number;
  lon: number;
  label: string;
}
export interface SharedGroup {
  rule: Rule;
  friends: SharedFriend[];
  /** Venue kinds the sender searched with (optional, so older links still open). */
  kinds?: VenueCategory[];
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

function b64urlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s: string): string {
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** The value after `#g=`. Lat/lon are rounded to 3 decimals (about 110 m) so homes aren't exact. */
export function encodeGroup(g: SharedGroup): string {
  const payload = { v: 1, r: g.rule, f: g.friends.map((f) => [f.name, round3(f.lat), round3(f.lon), f.label]), ...(g.kinds ? { k: g.kinds } : {}) };
  return b64urlEncode(JSON.stringify(payload));
}

/** Parse a location hash such as "#g=...". Returns null for anything missing or malformed. */
export function decodeGroup(hash: string): SharedGroup | null {
  const m = /^#?g=([A-Za-z0-9_-]+)$/.exec(hash);
  if (!m) return null;
  try {
    const p = JSON.parse(b64urlDecode(m[1]!)) as { v?: unknown; r?: unknown; f?: unknown; k?: unknown };
    if (p.v !== 1 || (p.r !== "fair" && p.r !== "total") || !Array.isArray(p.f)) return null;
    if (p.f.length < 2 || p.f.length > 6) return null;
    const friends: SharedFriend[] = [];
    for (const row of p.f) {
      if (!Array.isArray(row) || row.length < 4) return null;
      const [name, lat, lon, label] = row as unknown[];
      if (typeof name !== "string" || typeof label !== "string") return null;
      if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      if (lat < 1.1 || lat > 1.6 || lon < 103.5 || lon > 104.2) return null; // roughly Singapore
      friends.push({ name: name.slice(0, 14), lat, lon, label: label.slice(0, 80) });
    }
    let kinds: VenueCategory[] | undefined;
    if (p.k !== undefined) {
      if (!Array.isArray(p.k) || !p.k.every((k) => (VENUE_CATEGORIES as readonly unknown[]).includes(k))) return null;
      kinds = VENUE_CATEGORIES.filter((c) => (p.k as unknown[]).includes(c));
    }
    return { rule: p.r, friends, ...(kinds ? { kinds } : {}) };
  } catch {
    return null;
  }
}

export function shareUrl(base: string, g: SharedGroup): string {
  return `${base.split("#")[0]}#g=${encodeGroup(g)}`;
}
