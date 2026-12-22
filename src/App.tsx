import { useCallback, useEffect, useState } from "react";
import { LockKeyhole, Mail } from "lucide-react";
import { api, bindWorkspace } from "./api";
import MailPage from "./MailPage";
import CalendarPage from "./calendar/CalendarPage";
import CallsPage from "./calls/CallsPage";
import DrivePage from "./drive/DrivePage";
import OfficeEditor from "./office/OfficeEditor";
import type { Session } from "./types";

export default function App() {
  const path = window.location.pathname.replace(/\/$/, "") || "/";
  const [session, setSession] = useState<Session>();
  const [sessionError, setSessionError] = useState("");
  const [locked, setLocked] = useState(false);
  const [check, setCheck] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const onRefresh = useCallback(() => setRefresh((value) => value + 1), []);

  useEffect(() => {
    if (locked) return;
    const controller = new AbortController();
    api<Session>("/api/session", { signal: controller.signal }).then((value) => {
      if (typeof value?.workspace !== "string" || !value.workspace || !value.addresses?.length) {
        throw new Error("Could not verify your workspace. Reload to sign in again.");
      }
      if (controller.signal.aborted || !bindWorkspace(value.workspace)) return;
      setSession((previous) => JSON.stringify(previous) === JSON.stringify(value) ? previous : value);
      setSessionError("");
    }).catch((err) => {
      if (!controller.signal.aborted) setSessionError(err.message);
    });
    return () => controller.abort();
  }, [refresh, check, locked]);

  useEffect(() => {
    const lock = () => {
      setLocked(true);
      setSession(undefined);
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) lock();
    };
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("flare-access") : null;
    const signOut = () => { channel?.postMessage(null); lock(); };
    if (channel && session?.workspace) {
      channel.onmessage = (event) => { if (event.data !== session.workspace) lock(); };
      channel.postMessage(session.workspace);
    }
    window.addEventListener("flare:lock", lock);
    window.addEventListener("flare:logout", signOut);
    window.addEventListener("pageshow", restored);
    return () => {
      channel?.close();
      window.removeEventListener("flare:lock", lock);
      window.removeEventListener("flare:logout", signOut);
      window.removeEventListener("pageshow", restored);
    };
  }, [session?.workspace]);

  useEffect(() => {
    const refreshVisible = () => {
      if (!document.hidden) onRefresh();
    };
    const timer = path === "/" ? window.setInterval(refreshVisible, 10000) : window.setInterval(() => {
      if (!document.hidden) setCheck((n) => n + 1);
    }, 30000);
    window.addEventListener("focus", refreshVisible);
    window.addEventListener("online", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshVisible);
      window.removeEventListener("online", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [path, onRefresh]);

  if (locked || !session) return <main className="gate-screen"><div className="gate-card">
    <div className="brand-mark"><Mail size={30} /></div><h1>Flaremail</h1>
    {locked || sessionError
      ? <><p>{locked ? "This workspace is locked. Reload to sign in again." : sessionError}</p><button className="primary-button" onClick={() => window.location.reload()}>Reload & sign in</button></>
      : <><span className="spin" aria-hidden="true">Loading…</span><p>Loading workspace…</p></>}
    <span className="gate-caption"><LockKeyhole size={13} /> Protected by Cloudflare Access</span>
  </div></main>;

  const props = { session, sessionError, refresh, onRefresh };
  switch (path) {
    case "/calendar": return <CalendarPage {...props} />;
    case "/calls": return <CallsPage {...props} />;
    case "/drive": return <DrivePage {...props} />;
    case "/office": return <DrivePage {...props} office />;
    case "/office/edit": return <OfficeEditor {...props} />;
    default: return <MailPage {...props} />;
  }
}
