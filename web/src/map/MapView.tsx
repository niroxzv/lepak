import { useEffect, useLayoutEffect, useRef } from "react";
import { lonLatToXY } from "@shared/graph-format.ts";
import { PALETTE } from "../theme/mapTheme.ts";
import { useStore } from "../state/store.ts";
import { attach, bindGestures, cancelAnimation, drawRoute, placeMarks, redrawAll, startAnimation } from "./mapCtl.ts";

/** Three canvases (base, explore, route) in a transformable layer, plus the DOM marks above them. */
export function MapView() {
  const stage = useRef<HTMLDivElement>(null);
  const layers = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const explore = useRef<HTMLCanvasElement>(null);
  const route = useRef<HTMLCanvasElement>(null);
  const marks = useRef<HTMLDivElement>(null);

  const data = useStore((s) => s.data);
  const theme = useStore((s) => s.theme);
  const friends = useStore((s) => s.friends);
  const result = useStore((s) => s.result);
  const phase = useStore((s) => s.phase);
  const placing = useStore((s) => s.placingFriendId);
  const viewVersion = useStore((s) => s.viewVersion);

  // mount: attach canvases, gestures, resize
  useEffect(() => {
    attach({ stage: stage.current!, layers: layers.current!, base: base.current!, explore: explore.current!, route: route.current!, marks: marks.current! });
    const off = bindGestures(stage.current!);
    let t = 0;
    const onResize = () => {
      clearTimeout(t);
      t = window.setTimeout(() => redrawAll(true), 80);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      off();
      attach(null);
    };
  }, []);

  // data arrives, or the theme changes: repaint everything
  useEffect(() => {
    if (data) redrawAll(true);
  }, [data]);
  useEffect(() => {
    redrawAll();
  }, [theme]);

  // friends moved or renamed: connectors; marks re-placed after React renders them
  useEffect(() => {
    drawRoute();
  }, [friends]);

  // a new result starts the animation; no result stops it
  useEffect(() => {
    const s = useStore.getState();
    if (result && s.phase === "animating") startAnimation(result, s.runId);
    else if (!result) cancelAnimation();
    return () => cancelAnimation();
  }, [result]);

  useLayoutEffect(() => {
    placeMarks();
  }, [friends, result, phase, viewVersion]);

  const C = PALETTE[theme];
  const spot = result?.msg.spot;
  return (
    <>
      <div id="stage" ref={stage} className={placing ? "placing" : ""} role="img" aria-label="Map of Singapore">
        <div className="layers" ref={layers}>
          <canvas id="base" ref={base} />
          <canvas id="explore" ref={explore} />
          <canvas id="route" ref={route} />
        </div>
      </div>
      <div className="marks" ref={marks}>
        {friends.map((f, i) => {
          if (!f.place) return null;
          const [x, y] = lonLatToXY(f.place.lon, f.place.lat);
          return (
            <div key={f.id} className="mark" style={{ ["--c" as string]: C[i] }} data-gx={x} data-gy={y}>
              <i />
              <span>
                {f.name}
                <small>{f.place.label}</small>
              </span>
            </div>
          );
        })}
        {result && spot && phase === "done" && (
          <div key={`meet${useStore.getState().runId}`} className="mark meet drop" data-gx={spot.x} data-gy={spot.y}>
            <i />
            <span>{result.msg.venue?.name ?? result.area}</span>
          </div>
        )}
      </div>
    </>
  );
}
