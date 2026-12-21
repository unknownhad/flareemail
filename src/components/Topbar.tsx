import { ChevronDown, Search, X } from "lucide-react";

type TopbarProps = {
  domain: string;
  domains: string[];
  query: string;
  searchRef: React.RefObject<HTMLInputElement | null>;
  onQueryChange(value: string): void;
  onDomainChange(value: string): void;
};

export default function Topbar({ domain, domains, query, searchRef, onQueryChange, onDomainChange }: TopbarProps) {
  return <>
    <div className="search-box">
      <Search size={17} />
      <input ref={searchRef} value={query} onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") onQueryChange(""); }}
        placeholder="Search your mail" aria-label="Search your mail" />
      {query
        ? <button className="icon-button" aria-label="Clear search" onClick={() => onQueryChange("")}><X size={15} /></button>
        : <kbd>Ctrl K</kbd>}
    </div>
    <label className="domain-label"><span className="domain-dot" />
      <select aria-label="Filter mail domain" value={domain} onChange={(event) => onDomainChange(event.target.value)}>
        <option value="">All domains</option>
        {domains.map((name) => <option key={name} value={name}>{name}</option>)}
      </select><ChevronDown size={13} />
    </label>
  </>;
}
