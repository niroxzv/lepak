/** Google Identity Services, loaded only when someone wants to sign in. */
interface Gis {
  accounts: {
    id: {
      initialize(o: { client_id: string; callback: (r: { credential: string }) => void; auto_select?: boolean; ux_mode?: "popup" }): void;
      renderButton(el: HTMLElement, o: Record<string, unknown>): void;
      disableAutoSelect(): void;
    };
  };
}
declare global {
  interface Window { google?: Gis }
}

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? "";
let loading: Promise<Gis> | null = null;
let onCredential: (c: string) => void = () => {};

function load(): Promise<Gis> {
  if (loading) return loading;
  loading = new Promise<Gis>((resolve, reject) => {
    if (window.google?.accounts?.id) return resolve(window.google);
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = () => (window.google?.accounts?.id ? resolve(window.google) : reject(new Error("Google sign-in didn't load")));
    s.onerror = () => {
      loading = null;
      reject(new Error("Google sign-in didn't load"));
    };
    document.head.appendChild(s);
  }).then((g) => {
    g.accounts.id.initialize({ client_id: CLIENT_ID, callback: (r) => onCredential(r.credential), ux_mode: "popup" });
    return g;
  });
  return loading;
}

/** Draw Google's own button into `el`; `cb` gets the ID token after the user picks an account. */
export async function renderGoogleButton(el: HTMLElement, theme: "light" | "dark", cb: (credential: string) => void) {
  if (!CLIENT_ID) throw new Error("Sign-in isn't set up here");
  onCredential = cb;
  const g = await load();
  g.accounts.id.renderButton(el, { type: "standard", theme: theme === "dark" ? "filled_black" : "outline", size: "large", shape: "pill", text: "continue_with", width: 240 });
}

export function forgetGoogle() {
  window.google?.accounts.id.disableAutoSelect();
}
