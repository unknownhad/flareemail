import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, LockKeyhole, LogOut, Menu, RefreshCw, Users, X, type LucideIcon } from "lucide-react";
import UsersDialog from "./UsersDialog";
import ServiceNavigation from "../components/ServiceNavigation";
import ThemeControl from "../components/ThemeControl";
import { initials } from "../mailbox";
import type { Session } from "../types";
import { getService, serviceIcons, type ServiceId } from "./serviceCatalog";
import { accents, useTheme } from "../theme";

export type PageProps = { session: Session; sessionError: string; refresh: number; onRefresh(): void };
type Props = Pick<PageProps, "session" | "sessionError"> & {
  service: ServiceId;
  primary: { icon: LucideIcon; label: string; run(): void; disabled?: boolean };
  sidebar(close: () => void): ReactNode;
  header?: ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
  children: ReactNode;
  className?: string;
};

export default function Workspace({ service, session, sessionError, primary, sidebar, header, onRefresh, refreshing, children, className = "" }: Props) {
  const [open, setOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const { accent, setAccent } = useTheme();
  const drawer = useRef<HTMLDialogElement>(null);
  const close = () => setOpen(false);
  const label = getService(service)!.label;
  const Icon = serviceIcons[service];
  useEffect(() => {
    document.title = service === "mail" ? "Flaremail" : `${label} · Flaremail`;
  }, [label, service]);
  useEffect(() => {
    if (!open || !drawer.current) return;
    const dialog = drawer.current;
    const media = matchMedia("(min-width: 701px)");
    dialog.showModal();
    media.addEventListener("change", close);
    return () => {
      dialog.close();
      media.removeEventListener("change", close);
    };
  }, [open]);

  const navigation = <ServiceNavigation current={service} />;
  const panel = <>
    <div className="sidebar-heading">
      <a className="brand" href="/" aria-label="Flaremail inbox">flare<span className="brand-light">mail</span></a>
      {open && <button className="icon-button" aria-label="Close navigation" onClick={close}><X size={19} /></button>}
    </div>
    <button className="primary-button compose-button" disabled={primary.disabled} onClick={() => { close(); primary.run(); }}>
      <primary.icon size={18} />{primary.label}
    </button>
    {sidebar(close)}
    <div className="sidebar-bottom">
      {session.admin && <button className="nav-item users-button" onClick={() => { close(); setManaging(true); }}>
        <Users size={17} />Manage users
      </button>}
      <div className="swatches" role="group" aria-label="Accent color">
        {accents.map((color) => <button key={color} data-accent={color} aria-label={`${color} accent`}
          title={`${color} accent`} aria-pressed={accent === color} onClick={() => setAccent(color)}>
          {accent === color && <Check size={14} strokeWidth={3} />}
        </button>)}
      </div>
      <div className="account">
        <span className="avatar owner-avatar">{initials(session.owner)}</span>
        <div><strong>Signed in as</strong><small title={session.owner}>{session.owner}</small></div>
        <a className="icon-button" href="/cdn-cgi/access/logout" aria-label="Sign out" title="Sign out"
          onClick={() => window.dispatchEvent(new Event("flare:logout"))}><LogOut size={17} /></a>
      </div>
    </div>
  </>;

  return <div className={`app ${service}-app ${className}`}>
    {open ? <dialog ref={drawer} className="navigation-dialog" aria-label="Navigation" onCancel={close}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <aside className="sidebar mobile-visible">{panel}</aside>
      {navigation}
    </dialog> : <>{navigation}<aside className="sidebar">{panel}</aside></>}
    <main className={`workspace ${service}-workspace`} inert={open} aria-hidden={open || undefined}>
      <header className="topbar">
        <button className="icon-button mobile-menu-button" aria-label="Open navigation" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <Menu size={21} />
        </button>
        {header ?? <h1><Icon size={21} />{label}</h1>}
        {onRefresh && <button className="icon-button" title={`Refresh ${service}`} aria-label={`Refresh ${service}`} onClick={onRefresh}>
          <RefreshCw size={17} className={refreshing ? "spin" : ""} />
        </button>}
        <ThemeControl />
        <span className="private-badge" title="Protected by Cloudflare Access"><LockKeyhole size={14} />Private workspace</span>
        {!open && service !== "calendar" && <button className="primary-button mobile-primary" title={primary.label}
          aria-label={primary.label} disabled={primary.disabled} onClick={primary.run}><primary.icon size={18} /></button>}
      </header>
      {sessionError && <div role="alert" className="error-banner">{sessionError}<button className="quiet-button" onClick={() => window.location.reload()}>Reload & reconnect</button></div>}
      {children}
    </main>
    {session.admin && managing && <UsersDialog close={() => setManaging(false)} />}
  </div>;
}
