import { useCallback, useEffect, useState } from "react";
import { LockKeyhole, Mail } from "lucide-react";
import { api } from "./api";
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
  const [refresh, setRefresh] = useState(0);
  const onRefresh = useCallback(() => setRefresh((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    api<Session>("/api/session", { signal: controller.signal }).then((value) => {
      if (controller.signal.aborted) return;
      setSession((previous) => JSON.stringify(previous) === JSON.stringify(value) ? previous : value);
      setSessionError("");
    }).catch((err) => {
      if (!controller.signal.aborted) setSessionError(err.message);
    });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    const refreshVisible = () => {
      if (!document.hidden) onRefresh();
    };
    const timer = path === "/" ? window.setInterval(refreshVisible, 10000) : undefined;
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

  if (!session) return <main className="gate-screen"><div className="gate-card">
    <div className="brand-mark"><Mail size={30} /></div><h1>Flaremail</h1>
    {sessionError
      ? <><p>{sessionError}</p><button className="primary-button" onClick={() => window.location.reload()}>Reload & sign in</button></>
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
