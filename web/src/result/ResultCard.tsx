import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { xyToLonLat } from "@shared/graph-format.ts";
import { openUrl } from "../lib/google.ts";
import { mv, toScreen, TOP } from "../map/mapCtl.ts";
import { closeCard, copyInvite, openCard } from "../state/actions.ts";
import { useStore } from "../state/store.ts";
import { MapPreview } from "./MapPreview.tsx";

export const KIND_LABEL: Record<string, string> = { mall: "Mall", hawker: "Hawker centre", food_court: "Food court", cafe: "Café" };

export function Headline() {
  const phase = useStore((s) => s.phase);
  const pct = useStore((s) => s.loadPct);
  const error = useStore((s) => s.error);
  const result = useStore((s) => s.result);
  const cardOpen = useStore((s) => s.cardOpen);
  let h = "Where should we meet?";
  let c1: ReactNode = null;
  if (phase === "loading") {
    h = "Loading Singapore's roads…";
    c1 = <b>{pct}%</b>;
  } else if (phase === "error") {
    h = "Couldn't load the map";
    c1 = error;
  } else if (phase === "searching" || phase === "animating") {
    h = "Finding your spot…";
    c1 = (
      <>
        <b id="cnt">0</b> roads checked
      </>
    );
  } else if (phase === "done" && result) {
    const { msg } = result;
    h = `Meet in ${result.area}`;
    c1 = (
      <>
        <b>{msg.checked.toLocaleString()}</b> roads checked
      </>
    );
  }
  return (
    <div className="say" id="say">
      <h1 id="sayh">{h}</h1>
      <div className="chips">
        {c1 && <span className="chip">{c1}</span>}
        {phase === "done" && result && !cardOpen && (
          <button type="button" className="chip see" onClick={openCard}>See the spot</button>
        )}
        {phase === "error" && <button type="button" className="chip retry" onClick={() => location.reload()}>Try again</button>}
      </div>
    </div>
  );
}

export function ResultCard() {
  const result = useStore((s) => s.result);
  const open = useStore((s) => s.cardOpen);
  const viewVersion = useStore((s) => s.viewVersion);
  const card = useRef<HTMLElement>(null);

  // desktop: docked on the right at >= 1100 px, otherwise next to the spot (phones: CSS makes it a bottom sheet)
  useLayoutEffect(() => {
    const el = card.current;
    if (!el || !result || innerWidth <= 760) return;
    if (mv.w >= 1100) {
      el.style.left = `${mv.w - 320 - 16}px`;
      el.style.top = `${TOP + 16}px`;
      return;
    }
    const [sx, sy0] = toScreen(result.msg.spot.x, result.msg.spot.y);
    const sy = sy0 + TOP, w = 320, h = el.offsetHeight || 480;
    let left = sx + 150;
    if (left + w > mv.w - 16) left = sx - 60 - w;
    left = Math.max(332, Math.min(left, mv.w - w - 64));
    el.style.left = `${left}px`;
    el.style.top = `${Math.max(TOP + 16, Math.min(sy - h / 2, innerHeight - h - 16))}px`;
  }, [result, open, viewVersion]);

  const r = result;
  const spot = r?.msg.spot;
  const venue = r?.msg.venue;
  const fair = r?.msg.rule === "fair";
  const rule = fair ? "Nobody travels much longer than anyone else." : "The least travel when you add up everyone's trips.";
  return (
    <section className={`card${open && r ? " show" : ""}`} id="card" ref={card} aria-live="polite" aria-labelledby="ctitle">
      <button className="icon close" type="button" aria-label="Close" onClick={closeCard}>
        <svg width="16" height="16" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
      </button>
      {r && spot && (
        <>
          <div className="top">
            <h2 id="ctitle">{venue?.name ?? r.area}</h2>
            <p className="sub">
              {venue && `${KIND_LABEL[venue.cat] ?? venue.cat} in ${r.area}. `}
              <span className="why">{rule}</span>
            </p>
          </div>
          <div className="stats">
            <div><b>{Math.round(r.longestMin)} min</b>longest trip</div>
            <div><b>{Math.round(r.totalMin)} min</b>total travel</div>
          </div>
          <MapPreview result={r} />
          <div className="actions">
            <a href={openUrl(spot.lat, spot.lon)} target="_blank" rel="noopener">Open in Google Maps</a>
            <button type="button" onClick={copyInvite}>Share this spot</button>
          </div>
          {r.msg.alternatives.length > 0 && (
            <details className="alts" open={innerWidth > 760}>
              <summary>{r.msg.alternatives.length} more {r.msg.alternatives.length === 1 ? "spot" : "spots"} nearby</summary>
              <ul>
                {r.msg.alternatives.map((a) => {
                  const [lon, lat] = xyToLonLat(a.x, a.y);
                  return (
                    <li key={a.id}>
                      <a href={openUrl(lat, lon)} target="_blank" rel="noopener">
                        <b>{a.name}</b>
                        <span>{KIND_LABEL[a.cat] ?? a.cat}, longest trip {Math.round(a.maxDs / 600)} min</span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
          <p className="fine">Drive times with no traffic, not public transport.</p>
        </>
      )}
    </section>
  );
}
