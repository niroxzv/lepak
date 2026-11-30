import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { GroupSummary } from "@shared/api.ts";
import { groupName, inviteByLink, newGroup, openGroup, openSheet, removeSavedGroup, useAccount } from "../account/account.ts";
import { listGroups } from "../account/api.ts";
import { addPerson, makeFriend, replaceGroup, startPlacing } from "../state/actions.ts";
import { useStore } from "../state/store.ts";
import { PlaceField } from "./PlaceField.tsx";

const PLUS = <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;
const CROSS = <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>;

/**
 * Top of the panel: which group this is and whether it's kept. Tap the name to switch groups or start a new one.
 * The user only has to learn one thing: "this is a group, and its name opens my other groups".
 */
export function GroupBox() {
  const me = useAccount((s) => s.me);
  const groupId = useAccount((s) => s.groupId);
  const saving = useAccount((s) => s.saving);
  const rows = useStore((s) => s.friends);
  const demo = useStore((s) => s.demo);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("pointerdown", away); window.removeEventListener("keydown", esc); };
  }, [open]);

  const title = demo ? "Example group" : groupName(rows);
  let status: ReactNode;
  if (!me) status = demo ? null : <button type="button" className="link" onClick={() => openSheet("signin")}>Sign in to save</button>;
  else if (saving) status = "Saving…";
  else if (groupId) status = <><i className="ok" aria-hidden="true" />Saved</>;
  else status = null;

  return (
    <div className={`gbox${groupId ? " saved" : ""}`} ref={box}>
      <button type="button" className="gb-switch" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((o) => !o)}>
        <span className="gb-label">Group</span>
        <span className="gb-name">{title}</span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
      {status && <p className="gb-status">{status}</p>}
      {open && <Switcher close={() => setOpen(false)} />}
    </div>
  );
}

function Switcher({ close }: { close: () => void }) {
  const me = useAccount((s) => s.me);
  const openId = useAccount((s) => s.groupId);
  const [list, setList] = useState<GroupSummary[] | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  useEffect(() => { if (me) listGroups().then(setList, () => setList([])); }, [me]);
  const fresh = () => {
    if (me) newGroup();
    else replaceGroup([makeFriend("Friend", null), makeFriend("Friend", null)]);
    close();
  };
  const del = async (id: string) => {
    if (sure !== id) return setSure(id);
    if (await removeSavedGroup(id)) setList((l) => l?.filter((g) => g.id !== id) ?? null);
    setSure(null);
  };
  return (
    <div className="gb-menu" role="menu">
      {me && list === null && <p className="gb-note">Loading your groups…</p>}
      {list?.map((g) => (
        <div key={g.id} className={`gb-item${g.id === openId ? " on" : ""}`}>
          <button type="button" role="menuitem" onClick={() => { void openGroup(g.id); close(); }}>
            <span>{g.name}</span>
            <small>{g.memberCount} {g.memberCount === 1 ? "person" : "people"}{g.id === openId ? " · showing now" : ""}</small>
          </button>
          <button type="button" className={`gb-del${sure === g.id ? " sure" : ""}`} aria-label={sure === g.id ? `Yes, delete ${g.name}` : `Delete ${g.name}`} onClick={() => void del(g.id)} onBlur={() => setSure((s) => (s === g.id ? null : s))}>
            {sure === g.id ? "Delete?" : CROSS}
          </button>
        </div>
      ))}
      <button type="button" className="gb-new" role="menuitem" onClick={fresh}>{PLUS}Start a new group</button>
      {!me && (
        <p className="gb-note">
          Sign in to keep more than one group. <button type="button" className="link" onClick={() => { close(); openSheet("signin"); }}>Sign in</button>
        </p>
      )}
    </div>
  );
}

/** Under the list: one way to add a person. Type them in, tap a friend, or send a link so they add themselves. */
export function AddSomeone() {
  const rows = useStore((s) => s.friends);
  const me = useAccount((s) => s.me);
  const friends = useAccount((s) => s.friends);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) nameRef.current?.focus(); }, [open]);
  if (rows.length >= 6) return null;
  const choices = friends.filter((f) => !rows.some((r) => r.userId === f.id));
  const done = () => { setOpen(false); setName(""); };
  if (!open)
    return (
      <button type="button" className="add-open" onClick={() => setOpen(true)}>
        {PLUS}Add someone
      </button>
    );
  return (
    <div className="add-box">
      <div className="add-head">
        <b>Add someone</b>
        <button type="button" className="icon" aria-label="Close" onClick={done}>{CROSS}</button>
      </div>
      <input ref={nameRef} className="add-name" autoComplete="off" placeholder="Their name" maxLength={14} value={name} onChange={(e) => setName(e.target.value)} aria-label="Their name" />
      <div className="add-place">
        <div className="add-place-f">
        <PlaceField
          friend={{ id: "new", name: name || "them", place: null }}
          empty="Where do they live?"
          onPick={(p) => { addPerson(name.trim() || "Friend", p); done(); return true; }}
        />
        </div>
        <button
          type="button"
          className="icon pick add-pin"
          aria-label="Pick where they live on the map"
          title="Pick on map"
          onClick={() => {
            const before = useStore.getState().friends.length;
            addPerson(name.trim() || "Friend", null);
            const added = useStore.getState().friends;
            done();
            if (added.length > before) startPlacing(added[added.length - 1]!.id);
          }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 15s5-4.6 5-8.5A5 5 0 0 0 3 6.5C3 10.4 8 15 8 15Z" fill="none" stroke="currentColor" strokeWidth="1.6" /><circle cx="8" cy="6.5" r="1.8" fill="currentColor" /></svg>
        </button>
      </div>
      {me && choices.length > 0 && (
        <>
          <p className="add-or">or</p>
          <div className="add-friends">
            {choices.map((f) => (
              <button key={f.id} type="button" onClick={() => { addPerson(f.name.slice(0, 14), f.home ? { ...f.home, source: "search" } : null, { userId: f.id, source: "friend" }); done(); }}>
                {f.name}
              </button>
            ))}
          </div>
        </>
      )}
      <p className="add-or">or</p>
      <button type="button" className="add-link" onClick={() => { inviteByLink(); done(); }}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M6.5 9.5 9.5 6.5M7 4.5l1-1a3 3 0 0 1 4.5 4.5l-1 1M9 11.5l-1 1A3 3 0 0 1 3.5 8l1-1" /></svg>
        Send them a link
      </button>
    </div>
  );
}
