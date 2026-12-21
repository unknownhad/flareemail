// Cloudflare Meet (formerly Orange Meets) joins rooms at /<roomName>.
// Never forward arbitrary pasted locations, query strings or fragments.
export const meetOrigin = "https://demo.orange.cloudflare.dev";
export const newRoom = () => `${meetOrigin}/flare-${crypto.randomUUID()}`;

export function roomLink(value: string, allowCode = false) {
  const input = value.trim();
  const code = input.startsWith(`${meetOrigin}/`) ? input.slice(meetOrigin.length + 1) : allowCode ? input : "";
  const match = /^([A-Za-z0-9_-]{3,80})(?:\/room)?\/?$/.exec(code);
  if (!match || ["new", "set-username", "partytracks", "call-quality-feedback"].includes(match[1].toLowerCase())) return "";
  return `${meetOrigin}/${match[1]}`;
}
