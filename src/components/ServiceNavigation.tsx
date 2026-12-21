import { SERVICE_CATALOG, availableServices, serviceIcons } from "../platform/serviceCatalog";

export default function ServiceNavigation({ current }: { current: "mail" | "calendar" }) {
  return <section className="service-navigation" aria-label="Services">
    <span className="section-label">SERVICES</span>
    <nav>
      {availableServices().map((service) => {
        const Icon = serviceIcons[service.id];
        const active = current === service.id;
        return <a className={`nav-item ${active ? "active" : ""}`} aria-current={active ? "page" : undefined}
          href={service.route} key={service.id} title={service.description}>
          <Icon size={18} /><span>{service.label}</span>
        </a>;
      })}
    </nav>
  </section>;
}

export function PlannedServices() {
  return <section className="service-navigation planned-services" aria-label="Upcoming services">
    {SERVICE_CATALOG.filter((service) => service.status === "planned").map((service) => {
      const Icon = serviceIcons[service.id];
      return <span className="nav-item service-planned" aria-disabled="true" key={service.id} title={service.description}>
        <Icon size={18} /><span>{service.label}</span><span className="nav-count">Soon</span>
      </span>;
    })}
  </section>;
}
