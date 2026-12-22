export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// Pin every request made by this document, including delayed autosave and
// multipart requests, to the account that opened it. Never repoint a live tab.
let workspace = "";
export function bindWorkspace(value: string) {
  if (workspace && workspace !== value) {
    window.dispatchEvent(new Event("flare:lock"));
    return false;
  }
  workspace = value;
  return true;
}

export function workspaceHeaders(initial?: HeadersInit) {
  const headers = new Headers(initial);
  if (workspace) headers.set("X-Flare-Workspace", workspace);
  // Access can return a detectable 401 for expired AJAX sessions instead of
  // an HTML login redirect. This does not extend or bypass token expiry.
  headers.set("X-Requested-With", "XMLHttpRequest");
  return headers;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = workspaceHeaders(init?.headers);
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers, credentials: "same-origin", cache: "no-store", redirect: "error" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "Cannot reach your workspace. Check your connection, or reload to sign in again.");
  }
  const isJson = response.headers.get("Content-Type")?.includes("application/json");
  if (workspace && ((response.status === 401 && isJson) ||
      (path === "/api/session" && [401, 403].includes(response.status)))) {
    window.dispatchEvent(new Event("flare:lock"));
  }
  if (!isJson) {
    throw new ApiError(response.status, "Your session may have expired. Reload this page to sign in again.");
  }
  const value = await response.json() as { error?: string };
  if (!response.ok) throw new ApiError(response.status, value.error || "The mailbox request failed.");
  return value as T;
}
export function jsonRequest(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
