import { useEffect, useRef, useState } from "react";
import { useStore } from "../state/store.ts";
import { doDeleteAccount, doSignOut, handleCredential, openSheet, useAccount } from "./account.ts";
import { renderGoogleButton } from "./google.ts";

/** Top bar, right end: "Sign in" when signed out, a round avatar when signed in. */
export function AccountButton() {
  const me = useAccount((s) => s.me);
  const checked = useAccount((s) => s.checked);
  const sheet = useAccount((s) => s.sheet);
  if (!checked) return null;
  if (!me)
    return (
      <button className="ghost" type="button" aria-expanded={sheet === "signin"} onClick={() => openSheet(sheet === "signin" ? null : "signin")}>
        Sign in
      </button>
    );
  return (
    <button className="avatar" type="button" aria-label={`${me.user.name}: open menu`} aria-expanded={sheet !== null} onClick={() => openSheet(sheet ? null : "menu")}>
      {me.user.picture ? <img src={me.user.picture} alt="" referrerPolicy="no-referrer" /> : <span>{me.user.name.slice(0, 1).toUpperCase()}</span>}
    </button>
  );
}

/** The one small card under the top bar: sign in, or the account menu. */
export function AccountSheet() {
  const sheet = useAccount((s) => s.sheet);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!sheet) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); openSheet(null); } };
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (!ref.current?.contains(t) && !t.closest(".bar")) openSheet(null);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown);
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener("pointerdown", onDown); };
  }, [sheet]);
  if (!sheet) return null;
  return (
    <div className="sheet" ref={ref} role="dialog" aria-label={TITLES[sheet]}>
      {sheet === "signin" && <SignIn />}
      {sheet === "menu" && <Menu />}
    </div>
  );
}
const TITLES = { signin: "Sign in", menu: "Menu" } as const;

function SignIn() {
  const note = useAccount((s) => s.signInNote);
  const theme = useStore((s) => s.theme);
  const box = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (box.current) renderGoogleButton(box.current, theme, (c) => void handleCredential(c)).catch((e: Error) => setErr(e.message));
  }, [theme]);
  return (
    <>
      <h2>{note ?? "Sign in to keep your groups"}</h2>
      <p className="hint">Your groups save on their own, and you can send friends a link to add themselves.</p>
      <div className="gbtn" ref={box} />
      {err && <p className="hint">{err}</p>}
      <p className="as-guest-row">
        <button type="button" className="as-guest" onClick={continueAsGuest}>Not now</button>
        <span>Your group stays on this device only.</span>
      </p>
    </>
  );
}

function Menu() {
  const me = useAccount((s) => s.me)!;
  const [sure, setSure] = useState(false);
  return (
    <>
      <p className="who-am-i">{me.user.name}<small>Your groups save on their own</small></p>
      <ul className="menu">
        <li><button type="button" onClick={() => void doSignOut()}>Sign out</button></li>
        <li>
          {sure ? (
            <button type="button" className="danger" onClick={() => void doDeleteAccount()}>Delete my account and groups?</button>
          ) : (
            <button type="button" className="quiet" onClick={() => setSure(true)}>Delete account</button>
          )}
        </li>
      </ul>
      <p className="menu-foot"><a href="/privacy" target="_blank" rel="noopener">Privacy</a></p>
    </>
  );
}

// ---------------------------------------------------------------- sign-in bubble
const NUDGE_KEY = "lepak-signin-nudge";
const nudgeDone = () => { try { return localStorage.getItem(NUDGE_KEY) !== null; } catch { return true; } };
export function continueAsGuest() {
  try { localStorage.setItem(NUDGE_KEY, "guest"); } catch { /* private mode */ }
  openSheet(null);
}

/** Signed out, after the first result: a small bubble under "Sign in" offering sign-in or "Continue as guest". */
export function SignInNudge() {
  const me = useAccount((s) => s.me);
  const checked = useAccount((s) => s.checked);
  const sheet = useAccount((s) => s.sheet);
  const phase = useStore((s) => s.phase);
  const demo = useStore((s) => s.demo);
  const [gone, setGone] = useState(nudgeDone);
  // only once they've made the group their own: never over the first example run
  if (!checked || me || gone || sheet || demo || phase !== "done") return null;
  return (
    <div className="nudge" role="dialog" aria-label="Save your group">
      <p><b>Keep this group?</b> Sign in and it saves on its own. Friends can also add themselves with a link.</p>
      <div className="nudge-acts">
        <button type="button" className="primary" onClick={() => { setGone(true); openSheet("signin"); }}>Sign in with Google</button>
        <button type="button" onClick={() => { setGone(true); continueAsGuest(); }}>Not now</button>
      </div>
    </div>
  );
}
