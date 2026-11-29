import { VENUE_CATEGORIES } from "@shared/data-files.ts";
import { removeFriend, renameFriend, run, setRule, startPlacing, stopPlacing, toggleKind } from "../state/actions.ts";
import { useStore } from "../state/store.ts";
import { PALETTE } from "../theme/mapTheme.ts";
import { KIND_LABEL } from "../result/ResultCard.tsx";
import { PlaceField } from "./PlaceField.tsx";
import { AddSomeone, GroupBox } from "./GroupBox.tsx";

export function GroupPanel() {
  const friends = useStore((s) => s.friends);
  const demo = useStore((s) => s.demo);
  const kinds = useStore((s) => s.kinds);
  const rule = useStore((s) => s.rule);
  const theme = useStore((s) => s.theme);
  const phase = useStore((s) => s.phase);
  const placing = useStore((s) => s.placingFriendId);
  const result = useStore((s) => s.result);
  const C = PALETTE[theme];
  const busy = phase === "loading" || phase === "searching" || phase === "animating" || phase === "error";

  return (
    <aside className="panel" aria-label="Who's coming">
      <GroupBox />
      <div className="sec">
        <div className="sec-head">
          <h2>
            Who's coming<span className="n">{friends.length} of 6</span>
          </h2>
        </div>
        {demo && (
          <p className="howto">
            These are example friends. Change each name and tap the area under it to set where they live, then press <b>Find our spot</b>.
          </p>
        )}
        <ul className="friends">
          {friends.map((f, i) => (
            <li key={f.id} className={`friend${placing === f.id ? " active" : ""}`} style={{ ["--c" as string]: C[i] }}>
              <span className="dot" aria-hidden="true" />
              <div className="who">
                {f.source === "guest" ? (
                  <>
                    <span className="name">{f.name}</span>
                    <span className="place fixed">{f.place?.label} <em>· joined by link</em></span>
                  </>
                ) : (
                  <>
                    <input aria-label={`Friend ${i + 1} name`} value={f.name} maxLength={14} onChange={(e) => renameFriend(f.id, e.target.value)} onBlur={(e) => { if (!e.target.value.trim()) renameFriend(f.id, "Friend"); }} />
                    <PlaceField friend={f} empty={f.source === "owner" ? "Where do you live?" : "Where do they live?"} />
                  </>
                )}
              </div>
              <div className="end">
                <span className="eta">{result && phase === "done" ? `${Math.round(result.tripMin[i]!)} min` : ""}</span>
                <div className="tools">
                  {f.source !== "guest" && <button
                    className="icon pick"
                    type="button"
                    aria-label={`Pick where ${f.name} lives on the map`}
                    title="Pick on map"
                    onClick={() => (placing === f.id ? stopPlacing() : startPlacing(f.id))}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16"><path d="M8 15s5-4.6 5-8.5A5 5 0 0 0 3 6.5C3 10.4 8 15 8 15Z" fill="none" stroke="currentColor" strokeWidth="1.6" /><circle cx="8" cy="6.5" r="1.8" fill="currentColor" /></svg>
                  </button>}
                  <button className="icon remove" type="button" aria-label={`Remove ${f.name}`} title="Remove" disabled={friends.length <= 2} onClick={() => removeFriend(f.id)}>
                    <svg width="14" height="14" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
        <AddSomeone />
      </div>
      <div className="sec">
        <p className="label">Meet at a</p>
        <div className="kinds" role="group" aria-label="Kinds of meeting place">
          {VENUE_CATEGORIES.map((k) => (
            <button key={k} type="button" aria-pressed={kinds.includes(k)} onClick={() => toggleKind(k)}>
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        {kinds.length === 0 && <p className="hint">No place type picked, so we'll find a spot on the road.</p>}
      </div>
      <div className="sec">
        <p className="label">What matters most?</p>
        <div className="rule" role="radiogroup" aria-label="What matters most">
          <button type="button" role="radio" aria-checked={rule === "fair"} onClick={() => setRule("fair")}>
            <b>Fair for everyone</b>
            <small>Nobody travels much longer than the rest</small>
          </button>
          <button type="button" role="radio" aria-checked={rule === "total"} onClick={() => setRule("total")}>
            <b>Least travel</b>
            <small>Shortest trips when you add them all up</small>
          </button>
        </div>
      </div>
      <div className="sec">
        <button className="go" type="button" disabled={busy} onClick={() => void run()}>
          Find our spot
        </button>
      </div>
    </aside>
  );
}
