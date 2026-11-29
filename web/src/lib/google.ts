export type PreviewMode = "onemap" | "mini" | "embed";

/** "Open in Google Maps": the keyless Maps URL. */
export function openUrl(lat: number, lon: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(5)}%2C${lon.toFixed(5)}`;
}

/** Which close-up the card shows. Default is OneMap tiles (free, no key). */
export function previewMode(mode: string | undefined): PreviewMode {
  return mode === "mini" || mode === "embed" ? mode : "onemap";
}

/**
 * The Google Maps Embed iframe URL for `embed` mode (needs a key). Any other mode, or `embed` without a key,
 * returns null, meaning the app draws its own close-up on a canvas.
 */
export function previewUrl(lat: number, lon: number, mode: string | undefined, key: string | undefined): string | null {
  if (mode !== "embed" || !key) return null;
  return `https://www.google.com/maps/embed/v1/place?key=${encodeURIComponent(key)}&q=${lat.toFixed(5)},${lon.toFixed(5)}&zoom=16`;
}

export function previewFromEnv(lat: number, lon: number): string | null {
  return previewUrl(lat, lon, import.meta.env.VITE_MAP_PREVIEW, import.meta.env.VITE_GOOGLE_EMBED_KEY);
}
