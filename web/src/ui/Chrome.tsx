import { resetView } from "../map/mapCtl.ts";
import { toggleTheme } from "../state/actions.ts";
import { useStore } from "../state/store.ts";
import { AccountButton } from "../account/AccountUI.tsx";

const SUN = (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><circle cx="8" cy="8" r="3" /><path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1" /></svg>
);
const MOON = (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7Z" /></svg>
);

export function TopBar({ guest = false }: { guest?: boolean }) {
  const theme = useStore((s) => s.theme);
  const label = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  return (
    <header className="bar">
      <div className="brand">
        <svg width="24" height="24" viewBox="0 0 32 32" aria-hidden="true">
          <path d="M8.5 9 16 16M23.5 8.5 16 16M8.5 23.5 16 16M23.5 23.5 16 16" stroke="currentColor" strokeOpacity=".6" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="8.5" cy="9" r="4" fill="#FF6B5E" /><circle cx="23.5" cy="8.5" r="4" fill="#5CC8FF" /><circle cx="8.5" cy="23.5" r="4" fill="#37F2A6" /><circle cx="23.5" cy="23.5" r="4" fill="#D46BFF" />
          <circle cx="16" cy="16" r="4.6" fill="currentColor" />
        </svg>
        lepak
      </div>
      <div className="spacer" />
      <button className="ghost square" type="button" aria-label={label} title={label} onClick={toggleTheme}>{theme === "dark" ? SUN : MOON}</button>
      {!guest && <AccountButton />}
    </header>
  );
}

export function MapButtons() {
  return (
    <div className="mapbtns">
      <button type="button" aria-label="Show the whole island" title="Show the whole island" onClick={resetView}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" /></svg>
      </button>
    </div>
  );
}

export function Toast() {
  const t = useStore((s) => s.toast);
  return (
    <div className={`toast${t ? " show" : ""}`} role="status">
      {t?.text}
    </div>
  );
}
