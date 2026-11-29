import type { BasemapFile, Manifest, PlacesFile } from "@shared/data-files.ts";
import type { Roads } from "@shared/graph-format.ts";
import { fetchGunzip, parseRoads } from "@shared/graph-format.ts";

export interface AppData {
  manifest: Manifest;
  roads: Roads;
  basemap: BasemapFile;
  places: PlacesFile;
  /** Absolute URL of the data folder (ends with "/"). */
  base: string;
}

const absolute = (p: string): string => {
  const u = new URL(p, location.href).href;
  return u.endsWith("/") ? u : `${u}/`;
};

async function fetchManifest(base: string): Promise<Manifest | null> {
  try {
    const res = await fetch(`${base}manifest.json`, { cache: "no-store" });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return null;
    return (await res.json()) as Manifest;
  } catch {
    return null;
  }
}

/** Where the data lives: VITE_DATA_BASE; in dev falls back to the synthetic fixture when /data/ is empty. */
export async function findManifest(): Promise<{ manifest: Manifest; base: string }> {
  const configured = import.meta.env.VITE_DATA_BASE || "/data/";
  const bases = [configured];
  if (import.meta.env.DEV && !import.meta.env.VITE_DATA_BASE) bases.push("/data-synthetic/");
  for (const b of bases) {
    const base = absolute(b.endsWith("/") ? b : `${b}/`);
    const manifest = await fetchManifest(base);
    if (manifest) return { manifest, base };
  }
  throw new Error("Couldn't find the map data");
}

async function json<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch ${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Load roads, basemap and places (the worker loads the graph and venues itself). onBytes gets finished file sizes. */
export async function loadData(found: { manifest: Manifest; base: string }, onBytes: (n: number) => void): Promise<AppData> {
  const { manifest, base } = found;
  const f = manifest.files;
  const done = <T,>(bytes: number) => (v: T): T => {
    onBytes(bytes);
    return v;
  };
  const [roadsBuf, basemap, places] = await Promise.all([
    fetchGunzip(base + f.roads.path).then(done(f.roads.bytes)),
    json<BasemapFile>(base + f.basemap.path).then(done(f.basemap.bytes)),
    json<PlacesFile>(base + f.places.path).then(done(f.places.bytes)),
  ]);
  return { manifest, roads: parseRoads(roadsBuf), basemap, places, base };
}
