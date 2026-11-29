import { useEffect, useState } from "react";
import type { JoinInfo } from "@shared/api.ts";
import { deleteJoin, getJoin, postJoin, putJoin } from "../account/api.ts";
import { ApiFailure } from "../lib/api.ts";
import { PlaceField } from "../panel/PlaceField.tsx";
import type { PlaceRef } from "../state/store.ts";

type Mine = { memberId: string; memberToken: string; name: string; place: PlaceRef };
const key = (code: string) => `lepak-join-${code}`;
function readMine(code: string): Mine | null {
  try {
    const m = JSON.parse(localStorage.getItem(key(code)) ?? "null") as Mine | null;
    return m && typeof m.memberId === "string" && typeof m.memberToken === "string" ? m : null;
  } catch { return null; }
}
function writeMine(code: string, m: Mine | null) {
  try { if (m) localStorage.setItem(key(code), JSON.stringify(m)); else localStorage.removeItem(key(code)); } catch { /* blocked */ }
}

/** /join/<code>: a friend adds their own name and place to someone's group. No sign-in. */
export function GuestPage({ code }: { code: string }) {
  const [info, setInfo] = useState<JoinInfo | null>(null);
  const [gone, setGone] = useState(false);
  const [mine, setMine] = useState<Mine | null>(() => readMine(code));
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(mine?.name ?? "");
  const [place, setPlace] = useState<PlaceRef | null>(mine?.place ?? null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = () => getJoin(code).then(setInfo, (e: unknown) => {
    if (e instanceof ApiFailure && e.status === 404) setGone(true);
    else setMsg("Can't reach lepak right now. Try again soon");
  });
  useEffect(() => { void load(); }, [code]); // eslint-disable-line react-hooks/exhaustive-deps

  const fail = (e: unknown) => {
    if (e instanceof ApiFailure && e.status === 404) { setGone(true); writeMine(code, null); setMine(null); }
    else if (e instanceof ApiFailure && e.code === "group_full") setMsg("Sorry, this group is full (6 people)");
    else if (e instanceof ApiFailure && e.code === "bad_request") setMsg("Check your name and place");
    else setMsg("That didn't work. Try again");
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    const n = name.trim();
    if (!n) return setMsg("Type your name first");
    if (!place) return setMsg("Choose where you're coming from");
    const body = { name: n.slice(0, 14), label: place.label.slice(0, 80), lat: place.lat, lon: place.lon };
    setBusy(true);
    try {
      if (mine) {
        await putJoin(code, mine.memberId, mine.memberToken, body);
        const m = { ...mine, name: body.name, place };
        writeMine(code, m);
        setMine(m);
      } else {
        const r = await postJoin(code, body);
        const m = { ...r, name: body.name, place };
        writeMine(code, m);
        setMine(m);
      }
      setEditing(false);
      void load();
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  const leave = async () => {
    if (!mine) return;
    setBusy(true);
    try {
      await deleteJoin(code, mine.memberId, mine.memberToken);
    } catch (err) {
      if (!(err instanceof ApiFailure && err.status === 404)) { setBusy(false); return fail(err); }
    }
    writeMine(code, null);
    setMine(null);
    setEditing(false);
    setBusy(false);
    void load();
  };

  const owner = info?.ownerName.split(/\s+/)[0] ?? "Your friend";
  let body: React.ReactNode;
  if (gone) {
    body = (
      <>
        <h1>This link doesn't work any more</h1>
        <p className="hint">Ask your friend for a new one.</p>
        <a className="go link" href="/">Open lepak</a>
      </>
    );
  } else if (!info) {
    body = <p className="hint">{msg ?? "Loading…"}</p>;
  } else if (mine && !editing) {
    body = (
      <>
        <h1>You're in!</h1>
        <p className="lead">{owner} will pick the spot.</p>
        <p className="hint">You're coming from <b>{mine.place.label}</b>.</p>
        <Names info={info} />
        <button className="go" type="button" onClick={() => { setName(mine.name); setPlace(mine.place); setEditing(true); }}>Change my place</button>
        <button className="ghost wide" type="button" disabled={busy} onClick={() => void leave()}>Remove me</button>
        {msg && <p className="hint err" role="alert">{msg}</p>}
      </>
    );
  } else if (info.full && !mine) {
    body = (
      <>
        <h1>{owner} invited you to lepak</h1>
        <Names info={info} />
        <p className="hint err">This group is full (6 people).</p>
      </>
    );
  } else {
    body = (
      <form onSubmit={(e) => void submit(e)}>
        <h1>{owner} invited you to lepak</h1>
        <p className="lead">Add your place and we'll find a spot that's fair for everyone.</p>
        <Names info={info} />
        <label className="field">
          <span>Your name</span>
          <input value={name} maxLength={14} autoComplete="given-name" onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="field">
          <span>Where are you coming from?</span>
          <div className="friend">
            <PlaceField friend={{ id: "guest", name: name || "you", place }} onPick={(p) => { setPlace(p); return true; }} empty="Choose a place" />
          </div>
        </div>
        <button className="go big" type="submit" disabled={busy}>{mine ? "Save" : "Add me"}</button>
        {mine && <button className="ghost wide" type="button" onClick={() => setEditing(false)}>Cancel</button>}
        {msg && <p className="hint err" role="alert">{msg}</p>}
      </form>
    );
  }
  return (
    <main className="guest">
      <div className="guest-card">{body}</div>
    </main>
  );
}

function Names({ info }: { info: JoinInfo }) {
  if (!info.members.length) return null;
  return (
    <p className="names">
      <span>Already in:</span> {info.members.map((m) => m.name).join(", ")}
    </p>
  );
}
