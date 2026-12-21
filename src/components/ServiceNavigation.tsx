import { Layers3 } from "lucide-react";
import { availableServices, serviceIcons, type ServiceId } from "../platform/serviceCatalog";

export default function ServiceNavigation({ current }: { current: ServiceId }) {
  return <nav className="app-switcher" aria-label="Services">
    <span className="workspace-mark" aria-hidden="true"><Layers3 size={27} /></span>
    {availableServices().map((service) => {
      const Icon = serviceIcons[service.id];
      const active = current === service.id;
      return <a aria-current={active ? "page" : undefined} aria-label={service.label}
        href={service.route} key={service.id} title={service.label}>
        <Icon size={21} /><span>{service.label.replace(/^Flare /, "")}</span>
      </a>;
    })}
  </nav>;
}
