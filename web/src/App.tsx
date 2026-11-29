import { useEffect } from "react";
import { acceptFriendLink, startAccount } from "./account/account.ts";
import { AccountSheet, SignInNudge } from "./account/AccountUI.tsx";
import { GuestPage } from "./guest/GuestPage.tsx";
import { MapView } from "./map/MapView.tsx";
import { GroupPanel } from "./panel/GroupPanel.tsx";
import { Headline, ResultCard } from "./result/ResultCard.tsx";
import { closeCard, init, stopPlacing } from "./state/actions.ts";
import { get } from "./state/store.ts";
import { MapButtons, Toast, TopBar } from "./ui/Chrome.tsx";

let started = false;

/** /join/<code> is the guest page; /friend/<code> accepts a friend link, then shows the normal app. */
const route = (() => {
  const m = /^\/(join|friend)\/([A-Za-z0-9_-]{4,64})\/?$/.exec(location.pathname);
  return m ? { kind: m[1] as "join" | "friend", code: m[2]! } : null;
})();

export function App() {
  const guest = route?.kind === "join";
  useEffect(() => {
    if (!started) {
      started = true;
      void init({ guest });
      if (!guest) {
        if (route?.kind === "friend") acceptFriendLink(route.code);
        void startAccount();
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (get().placingFriendId) stopPlacing();
      else closeCard();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [guest]);

  if (guest)
    return (
      <>
        <TopBar guest />
        <MapView />
        <GuestPage code={route!.code} />
        <Toast />
        <div className="attrib">© OpenStreetMap contributors</div>
      </>
    );
  return (
    <>
      <TopBar />
      <MapView />
      <Headline />
      <GroupPanel />
      <MapButtons />
      <ResultCard />
      <AccountSheet />
      <SignInNudge />
      <Toast />
      <div className="attrib">© OpenStreetMap contributors</div>
    </>
  );
}
