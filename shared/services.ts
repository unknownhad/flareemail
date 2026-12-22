/**
 * The platform catalog is deliberately provider-neutral.
 *
 * A service can be hosted in the owner's Cloudflare account while also
 * supporting optional Google adapters. Provider credentials and sync state
 * never belong in this catalog.
 */
export type ServiceId = "mail" | "calendar" | "calls" | "drive" | "office" | "tasks";
export type ServiceProvider = "cloudflare" | "google";
export type ServiceStatus = "active" | "planned";

export interface ServiceDefinition {
  id: ServiceId;
  label: string;
  route: string;
  status: ServiceStatus;
  providers: readonly ServiceProvider[];
  description: string;
}

export const SERVICE_CATALOG = [
  {
    id: "mail",
    label: "Mail",
    route: "/",
    status: "active",
    providers: ["cloudflare"],
    description: "Private mail stored in the owner's Cloudflare account.",
  },
  {
    id: "calendar",
    label: "Flare Calendar",
    route: "/calendar",
    status: "active",
    providers: ["cloudflare"],
    description: "Personal events stored in your Cloudflare account.",
  },
  {
    id: "calls",
    label: "Flare Calls",
    route: "/calls",
    status: "active",
    providers: ["cloudflare"],
    description: "Create and join Cloudflare Meet rooms.",
  },
  {
    id: "drive",
    label: "Flare Drive",
    route: "/drive",
    status: "active",
    providers: ["cloudflare"],
    description: "Private files in your Cloudflare account.",
  },
  {
    id: "office",
    label: "Flare Office",
    route: "/office",
    status: "active",
    providers: ["cloudflare"],
    description: "Edit documents in the browser and save them to Flare Drive.",
  },
  {
    id: "tasks",
    label: "Tasks",
    route: "/tasks",
    status: "planned",
    providers: ["cloudflare", "google"],
    description: "Local tasks with optional Google Tasks synchronization.",
  },
] as const satisfies readonly ServiceDefinition[];

export function getService(id: string) {
  return SERVICE_CATALOG.find((service) => service.id === id);
}

export function availableServices() {
  return SERVICE_CATALOG.filter((service) => service.status === "active");
}
