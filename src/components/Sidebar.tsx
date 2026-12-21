import { Globe, Shield } from "lucide-react";
import { folders } from "../mailbox";

type SidebarProps = {
  folder: string;
  searching: boolean;
  counts: Record<string, number>;
  domain: string;
  domains: string[];
  onNavigate(id: string): void;
  onSpamRules(): void;
  onDomainChange(value: string): void;
};

export default function Sidebar({ folder, searching, counts, domain, domains, onNavigate, onSpamRules, onDomainChange }: SidebarProps) {
  return <>
    <span className="section-label">Folders</span>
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
    <section className="domain-navigation" aria-label="Configured mail domains">
      <span className="section-label">Domains</span>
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
    <button className="nav-item spam-rules-button" onClick={onSpamRules}>
      <Shield size={18} /><span>Spam rules</span>
    </button>
  </>;
}
