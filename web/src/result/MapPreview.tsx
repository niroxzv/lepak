import { useEffect, useRef } from "react";
import { PROJECTION } from "@shared/graph-format.ts";
import { MINI, PALETTE } from "../theme/mapTheme.ts";
import { drawGround, drawRoads, strokeRoutes } from "../map/draw.ts";
import { previewFromEnv, previewMode } from "../lib/google.ts";
import { useStore } from "../state/store.ts";
import type { ResultView } from "../state/store.ts";

const SPAN_M = 1100; // width of the vector close-up in metres
const Z = 16; // OneMap tile zoom (about 2.4 m per pixel)
const TILE = 256;
const ONEMAP = "https://www.onemap.gov.sg/maps/tiles";
const ONEMAP_STYLE = { dark: "Night", light: "Default" } as const;

// Tiles stay cached for the page's lifetime, so reopening a card redraws instantly.
const tileCache = new Map<string, HTMLImageElement>();
function tile(url: string, onLoad: () => void): HTMLImageElement {
  let img = tileCache.get(url);
  if (!img) {
    img = new Image();
    img.decoding = "async";
    img.src = url;
    tileCache.set(url, img);
  }
  if (!img.complete) img.addEventListener("load", onLoad, { once: true });
  return img;
}

/** Web Mercator world pixel of a lon/lat at zoom Z. */
function worldPx(lon: number, lat: number): [number, number] {
  const n = TILE * 2 ** Z;
  const s = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
}

/**
 * The card's close-up. Default: OneMap's official basemap (no key needed) with our routes and pin on top.
 * `mini` draws our own vector map; `embed` uses the Google Maps Embed iframe (needs a billed key).
 */
export function MapPreview({ result }: { result: ResultView }) {
  const { spot } = result.msg;
  const url = previewFromEnv(spot.lat, spot.lon);
  const useTiles = !url && previewMode(import.meta.env.VITE_MAP_PREVIEW) === "onemap";
  const ref = useRef<HTMLCanvasElement>(null);
  const data = useStore((s) => s.data);
  const theme = useStore((s) => s.theme);
  const open = useStore((s) => s.cardOpen);

  useEffect(() => {
    const c = ref.current;
    if (url || !c || !data || !open) return;
    let live = true;
    const r = c.getBoundingClientRect();
    const w = r.width || 320, h = r.height || 180, dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const g = c.getContext("2d")!;
    const col = MINI[theme];
    // With tiles, our grid (metres from LON0/LAT0) is scaled to match zoom Z; near the equator one scale fits both axes.
    const k = useTiles ? (TILE * 2 ** Z) / 360 / PROJECTION.M_PER_DEG_LON : w / SPAN_M;
    const v = { s: k, ox: w / 2 - spot.x * k, oy: h / 2 - spot.y * k };

    const paint = () => {
      if (!live) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      let tilesReady = false;
      if (useTiles) {
        const [cx, cy] = worldPx(spot.lon, spot.lat);
        const x0 = cx - w / 2, y0 = cy - h / 2;
        const imgs: [HTMLImageElement, number, number][] = [];
        for (let ty = Math.floor(y0 / TILE); ty <= Math.floor((y0 + h) / TILE); ty++)
          for (let tx = Math.floor(x0 / TILE); tx <= Math.floor((x0 + w) / TILE); tx++)
            imgs.push([tile(`${ONEMAP}/${ONEMAP_STYLE[theme]}/${Z}/${tx}/${ty}.png`, paint), tx * TILE - x0, ty * TILE - y0]);
        tilesReady = imgs.every(([img]) => img.complete && img.naturalWidth > 0);
        if (tilesReady) for (const [img, x, y] of imgs) g.drawImage(img, x, y, TILE, TILE);
      }
      if (!tilesReady) {
        // Our own map: the `mini` mode, and the stand-in while tiles load or if OneMap is down.
        drawGround(g, data.basemap, v, w, h, col);
        drawRoads(g, data.roads, v, w, h, { road: col.road, fast: col.fast, casing: col.casing, rLW: 0, fLW: 0 }, 1, { minor: 3, main: 4.5, fast: 6.5 });
      }
      strokeRoutes(g, data.roads, v, result.msg.trips, PALETTE[theme], 3, 3, tilesReady ? (theme === "dark" ? "rgba(0,0,0,.6)" : "rgba(255,255,255,.9)") : col.land, 1);
      if (!tilesReady) {
        // nearby area names (OneMap tiles carry their own labels)
        const muted = getComputedStyle(document.documentElement).getPropertyValue("--muted");
        g.font = "500 12px Archivo, system-ui, sans-serif";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.lineJoin = "round";
        const p = data.places;
        for (let i = 0; i < p.name.length; i++) {
          const sx = p.x[i]! * k + v.ox, sy = p.y[i]! * k + v.oy;
          if (sx < 30 || sx > w - 30 || sy < 12 || sy > h - 12 || p.name[i] === result.area) continue;
          g.strokeStyle = col.land;
          g.lineWidth = 3;
          g.strokeText(p.name[i]!, sx, sy);
          g.fillStyle = muted;
          g.fillText(p.name[i]!, sx, sy);
        }
      }
      // teardrop pin, tip on the spot
      g.save();
      g.translate(w / 2, h / 2);
      g.shadowColor = "rgba(0,0,0,.35)";
      g.shadowBlur = 6;
      g.shadowOffsetY = 2;
      g.beginPath();
      g.moveTo(0, 0);
      g.arc(0, -20, 10, Math.PI / 6, (Math.PI * 5) / 6, true);
      g.closePath();
      g.fillStyle = "#E5533D";
      g.fill();
      g.shadowColor = "transparent";
      g.beginPath();
      g.arc(0, -20, 3.8, 0, Math.PI * 2);
      g.fillStyle = "#FFFFFF";
      g.fill();
      g.restore();
    };
    paint();
    return () => {
      live = false;
    };
  }, [url, useTiles, data, theme, open, result, spot.x, spot.y, spot.lat, spot.lon]);

  return (
    <div className="gmap">
      {url ? (
        <iframe src={url} title="Google Map of the meeting spot" loading="lazy" referrerPolicy="no-referrer-when-downgrade" />
      ) : (
        <canvas ref={ref} role="img" aria-label="Map close-up of the meeting spot" />
      )}
      {useTiles && (
        // OneMap's terms of use require its logo and this attribution on the map.
        <div className="om-attr">
          <img src="https://www.onemap.gov.sg/web-assets/images/logo/om_logo.png" alt="" width={14} height={14} />
          <a href="https://www.onemap.gov.sg/" target="_blank" rel="noopener noreferrer">OneMap</a> © contributors |{" "}
          <a href="https://www.sla.gov.sg/" target="_blank" rel="noopener noreferrer">Singapore Land Authority</a>
        </div>
      )}
    </div>
  );
}
