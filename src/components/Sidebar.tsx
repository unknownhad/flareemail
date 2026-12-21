import { CalendarPlus, Globe, LogOut, Mail, PenLine, Shield } from "lucide-react";
import type { Session } from "../types";
import { folders, initials } from "../mailbox";
import ServiceNavigation, { PlannedServices } from "./ServiceNavigation";

type SidebarProps = {
  session: Session;
  folder: string;
  searching: boolean;
  counts: Record<string, number>;
  mobileMenu: boolean;
  domain: string;
  domains: string[];
  onNavigate(id: string): void;
  onCompose(): void;
  onSpamRules(): void;
  onDomainChange(value: string): void;
};

export function SidebarFrame({ session, mobileMenu, service, onPrimary, children }: {
  session: Session;
  mobileMenu: boolean;
  service: "mail" | "calendar";
  onPrimary(): void;
  children: React.ReactNode;
}) {
  return <aside className={`sidebar ${mobileMenu ? "mobile-visible" : ""}`}>
    <a className="brand" href="/" aria-label="Flaremail inbox">
      <span className="brand-mark"><Mail size={23} /></span>
      <span>flare<span className="brand-light">mail</span><small>WEBMAIL ON CLOUDFLARE</small></span>
    </a>
    <button className="primary-button compose-button" onClick={onPrimary}>
      {service === "mail" ? <><PenLine size={18} />Compose</> : <><CalendarPlus size={18} />New event</>}
      <span className="compose-plus" aria-hidden="true">+</span>
    </button>
    <ServiceNavigation current={service} />
    {children}
    <div className="sidebar-bottom">
      <PlannedServices />
      <div className="account">
        <span className="avatar owner-avatar">{initials(session.owner)}</span>
        <div><strong>Signed in as</strong><small>{session.owner}</small></div>
        <a className="icon-button" href="/cdn-cgi/access/logout" aria-label="Sign out"><LogOut size={16} /></a>
      </div>
    </div>
  </aside>;
}

export default function Sidebar({ session, folder, searching, counts, mobileMenu, domain, domains, onNavigate, onCompose, onSpamRules, onDomainChange }: SidebarProps) {
  return <SidebarFrame session={session} mobileMenu={mobileMenu} service="mail" onPrimary={onCompose}>
    <section className="domain-navigation" aria-label="Configured mail domains">
      <span className="section-label">DOMAINS</span>
      <nav aria-label="Mail domains">
        <button className={`nav-item ${domain === "" ? "active" : ""}`} aria-pressed={domain === ""} onClick={() => onDomainChange("")}>
          <Globe size={17} /><span>All domains</span>
        </button>
        {domains.map((name) => <button key={name} className={`nav-item ${domain === name ? "active" : ""}`}
          aria-label={`Filter domain ${name}`} aria-pressed={domain === name} title={name} onClick={() => onDomainChange(name)}>
          <Globe size={17} /><span className="domain-name">{name}</span>
        </button>)}
      </nav>
    </section>
    <span className="section-label">MAIL</span>
    <nav aria-label="Mailbox folders">
      {folders.map((item) => <button key={item.id}
        className={`nav-item ${folder === item.id && !searching ? "active" : ""}`}
        aria-current={folder === item.id && !searching ? "page" : undefined}
        aria-label={item.id === "inbox" ? `Inbox, ${counts.inbox === undefined ? "counts unavailable" : `${counts.inbox} unread, ${counts.inboxTotal} total`}` : undefined}
        title={item.id === "inbox" && counts.inbox !== undefined ? `${counts.inbox} unread · ${counts.inboxTotal} total` : undefined}
        onClick={() => onNavigate(item.id)}>
        <item.icon size={18} /><span>{item.label}</span>
        {item.id === "inbox"
          ? <span className={`nav-count inbox-count ${counts.inbox ? "has-unread" : ""}`}>{counts.inbox?.toLocaleString() ?? "–"}</span>
          : !!counts[item.id] && <span className="nav-count">{counts[item.id].toLocaleString()}</span>}
      </button>)}
    </nav>
    <button className="nav-item spam-rules-button" onClick={onSpamRules}>
      <Shield size={18} /><span>Spam rules</span>
    </button>
  </SidebarFrame>;
}
