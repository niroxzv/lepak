import { useEffect, useMemo, useRef, useState } from "react";
import type { AddressHit } from "@shared/api.ts";
import { xyToLonLat } from "@shared/graph-format.ts";
import { ApiFailure, searchAddress } from "../lib/api.ts";
import { setFriendPlace, startPlacing } from "../state/actions.ts";
import { useStore } from "../state/store.ts";
import type { PlaceRef } from "../state/store.ts";

type Row = { key: string; title: string; sub?: string; pick: () => PlaceRef };

type Target = { id: string; name: string; place: { label: string } | null };

/**
 * The muted line under a friend's name. Click: an inline combobox with local areas and OneMap addresses.
 * Default: the place is snapped and stored on the friend. `onPick` replaces that (home, guest page); return true to close.
 */
export function PlaceField({ friend, onPick, onPin, empty = "Choose a place", startOpen = false }: { friend: Target; onPick?: (p: PlaceRef) => boolean | Promise<boolean>; onPin?: () => void; empty?: string; startOpen?: boolean }) {
  // Drop a pin on the map instead of searching: a friend's row by default, or whatever the caller wants.
  const pin = onPin ?? (onPick ? undefined : () => startPlacing(friend.id));
  const [open, setOpen] = useState(startOpen);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<AddressHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const places = useStore((s) => s.data?.places);
  const address = useStore((s) => s.address);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    // Tap anywhere else: back to the plain field
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) {
        setOpen(false);
        setQ("");
      }
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  // OneMap search: 3+ characters or a 6-digit postal code, 300 ms debounce, stale requests aborted
  useEffect(() => {
    const t = q.trim();
    setNote(null);
    if (!open || address === "off" || !(t.length >= 3 || /^\d{6}$/.test(t))) {
      setHits([]);
      setBusy(false);
      return;
    }
    const ctl = new AbortController();
    setBusy(true);
    const id = window.setTimeout(() => {
      searchAddress(t, 1, ctl.signal)
        .then((r) => {
          setHits(r.results);
          setBusy(false);
        })
        .catch((e: unknown) => {
          if ((e as Error).name === "AbortError") return;
          setBusy(false);
          setHits([]);
          setNote(e instanceof ApiFailure && e.code === "rate_limited" ? "Too many searches, try again in a moment" : "Address search isn't available right now");
        });
    }, 300);
    return () => {
      clearTimeout(id);
      ctl.abort();
    };
  }, [q, open, address]);

  const localRows = useMemo<Row[]>(() => {
    if (!places) return [];
    const t = q.trim().toLowerCase();
    const seen = new Set<string>();
    const rows: Row[] = [];
    for (let i = 0; i < places.name.length; i++) {
      const name = places.name[i]!;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      if (t ? !key.includes(t) : places.kind[i]! > 1) continue; // empty box: towns and suburbs only
      seen.add(key);
      rows.push({
        key: `a${i}`,
        title: name,
        pick: () => {
          const [lon, lat] = xyToLonLat(places.x[i]!, places.y[i]!);
          return { label: name, lon, lat, source: "area" };
        },
      });
    }
    rows.sort((a, b) => a.title.localeCompare(b.title));
    return rows.slice(0, t ? 5 : 60);
  }, [places, q]);

  const addrRows: Row[] = hits.map((h, i) => ({
    key: `h${i}`,
    title: h.label,
    sub: h.sub,
    pick: () => ({ label: h.label, sub: h.sub, lon: h.lon, lat: h.lat, source: "search" }),
  }));
  const rows = [...addrRows, ...localRows];

  const choose = async (r: Row) => {
    const ok = onPick ? await onPick(r.pick()) : await setFriendPlace(friend.id, r.pick());
    if (ok) {
      setOpen(false);
      setQ("");
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(rows.length - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter" && rows[active]) {
      e.preventDefault();
      void choose(rows[active]!);
    }
  };

  return (
    <>
      {!open && <button
        type="button"
        className={`place${friend.place ? "" : " empty"}`}
        aria-expanded={open}
        aria-label={`Where ${friend.name} lives: ${friend.place?.label ?? "not chosen"}. Change`}
        onClick={() => {
          setOpen((o) => !o);
          setActive(0);
        }}
      >
        {friend.place?.label ?? empty}
      </button>}
      {open && (
        <div className="pf" ref={box} style={{ gridColumn: "1 / -1" }}>
          <input
            ref={input}
            value={q}
            placeholder={friend.place?.label ?? (address === "off" ? "Search areas" : "Area, postal code or address")}
            aria-label={`Search a place for ${friend.name}`}
            role="combobox"
            aria-expanded="true"
            aria-controls={`pf-${friend.id}`}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKey}
            autoComplete="off"
            spellCheck={false}
          />
          {pin && (
            <button type="button" className="pf-pin" onClick={() => { setOpen(false); setQ(""); pin(); }}>
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 15s5-4.6 5-8.5A5 5 0 0 0 3 6.5C3 10.4 8 15 8 15Z" fill="none" stroke="currentColor" strokeWidth="1.6" /><circle cx="8" cy="6.5" r="1.8" fill="currentColor" /></svg>
              Drop a pin on the map
            </button>
          )}
          <ul id={`pf-${friend.id}`} role="listbox">
            {addrRows.length > 0 && <li className="grp" role="presentation">Addresses</li>}
            {addrRows.map((r, i) => (
              <li key={r.key} role="option" aria-selected={active === i} onMouseEnter={() => setActive(i)} onClick={() => void choose(r)}>
                {r.title}
                <small>{r.sub}</small>
              </li>
            ))}
            {localRows.length > 0 && <li className="grp" role="presentation">{q.trim() ? "Areas" : "Quick picks"}</li>}
            {localRows.map((r, i) => (
              <li key={r.key} role="option" aria-selected={active === addrRows.length + i} onMouseEnter={() => setActive(addrRows.length + i)} onClick={() => void choose(r)}>
                {r.title}
              </li>
            ))}
            {busy && <li className="none">Searching…</li>}
            {!busy && rows.length === 0 && <li className="none">{q.trim().length >= 3 ? "No matches" : "Type an area or address"}</li>}
            {note && <li className="none">{note}</li>}
          </ul>
          <div className="pf-foot">
            {address === "off" ? "Address search is off. Pick an area, or tap the map." : "Address search by OneMap"}
          </div>
        </div>
      )}
    </>
  );
}
