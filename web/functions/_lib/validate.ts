import type { Place } from "../../../shared/api.ts";
import { VENUE_CATEGORIES, type VenueCategory } from "../../../shared/data-files.ts";
import { badRequest } from "./http.ts";

export const BOUNDS = { minLat: 1.15, maxLat: 1.48, minLon: 103.6, maxLon: 104.1 };

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Trimmed, whitespace-collapsed text of 1..max chars (0..max when optional), no control characters. */
/**
 * Invisible and text-direction characters: a name made only of these looks empty, and a right-to-left override
 * flips how the rest reads (spoofing). Zero-width joiner (U+200D, emoji) and non-joiner (U+200C, some scripts) stay.
 */
export const INVISIBLE = /[\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

export function text(v: unknown, field: string, max: number, optional = false): string {
  if (v === undefined || v === null) {
    if (optional) return "";
    throw badRequest(`${field} is required`);
  }
  if (typeof v !== "string") throw badRequest(`${field} must be a string`);
  if (/[\u0000-\u0008\u000e-\u001f\u007f]/.test(v)) throw badRequest(`${field} has invalid characters`);
  const s = v.replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  const n = [...s].length;
  if ((!optional && n === 0) || n > max) throw badRequest(`${field} must be ${optional ? 0 : 1} to ${max} characters`);
  return s;
}

export function coords(lat: unknown, lon: unknown): { lat: number; lon: number } {
  if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw badRequest("lat and lon must be numbers");
  }
  if (lat < BOUNDS.minLat || lat > BOUNDS.maxLat || lon < BOUNDS.minLon || lon > BOUNDS.maxLon) {
    throw badRequest("Location must be in Singapore");
  }
  return { lat, lon };
}

export function place(v: unknown): Place {
  if (!isObject(v)) throw badRequest("Expected {label, lat, lon}");
  return { label: text(v.label, "label", 80), ...coords(v.lat, v.lon) };
}

export function kinds(v: unknown): VenueCategory[] {
  if (!Array.isArray(v) || v.length === 0) throw badRequest("kinds must be a non-empty array");
  const all = VENUE_CATEGORIES as readonly string[];
  const out: VenueCategory[] = [];
  for (const k of v) {
    if (typeof k !== "string" || !all.includes(k)) throw badRequest("kinds has an unknown category");
    if (!out.includes(k as VenueCategory)) out.push(k as VenueCategory);
  }
  return out;
}

export function placeFromRow(label: string | null, lat: number | null, lon: number | null): Place | null {
  return label !== null && lat !== null && lon !== null ? { label, lat, lon } : null;
}
