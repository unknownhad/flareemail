import { useCallback, useEffect, useState } from "react";
import { LockKeyhole, Mail } from "lucide-react";
import { api } from "./api";
import MailPage from "./MailPage";
import CalendarPage from "./calendar/CalendarPage";
import type { Session } from "./types";

export default function App() {
  const calendar = /^\/calendar\/?$/.test(window.location.pathname);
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
    const timer = calendar ? undefined : window.setInterval(refreshVisible, 10000);
    window.addEventListener("focus", refreshVisible);
    window.addEventListener("online", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshVisible);
      window.removeEventListener("online", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [calendar, onRefresh]);

  if (!session) return <main className="gate-screen"><div className="gate-card">
    <div className="brand-mark"><Mail size={30} /></div><h1>Flaremail</h1>
    {sessionError
      ? <><p>{sessionError}</p><button className="primary-button" onClick={() => window.location.reload()}>Reload & sign in</button></>
      : <><span className="spin" aria-hidden="true">Loading…</span><p>Loading mailbox…</p></>}
    <span className="gate-caption"><LockKeyhole size={13} /> Protected by Cloudflare Access</span>
  </div></main>;

  const Page = calendar ? CalendarPage : MailPage;
  return <Page session={session} sessionError={sessionError} refresh={refresh} onRefresh={onRefresh} />;
}
