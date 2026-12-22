import { MIME_LIMITS } from "./constants";

// Cloudflare as the receiving MX prepends its own field. Headers.get()
// merges duplicates, so read just the first physical field in wire order.
// https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#authentication-results
function firstResults(raw: Uint8Array) {
  const head = new TextDecoder().decode(raw.subarray(0, MIME_LIMITS.maxHeadersSize));
  const end = head.search(/\r?\n\r?\n/);
  if (end < 0) return;
  const parts: string[] = [];
  for (const line of head.slice(0, end).split(/\r?\n/)) {
    if (/^[ \t]/.test(line)) {
      if (parts.length) parts.push(line);
      continue;
    }
    if (parts.length) break;
    const colon = line.indexOf(":");
    if (colon <= 0 || !/^[!-9;-~]+$/.test(line.slice(0, colon))) return;
    if (line.slice(0, colon).toLowerCase() === "authentication-results") parts.push(line.slice(colon + 1));
  }
  return parts.join("");
}

// Bounded RFC 8601 subset. Mask quoted values and nested comments before
// examining result clauses: a semicolon in a reason is never a new verdict.
function clauses(value: string) {
  if (value.length > 16384 || /[^\t\x20-\x7e]/.test(value)) return;
  let depth = 0, quoted = false, text = "";
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if ((depth || quoted) && c === "\\") { i++; continue; }
    if (quoted) {
      if (c === '"') quoted = false;
    } else if (c === "(") {
      if (++depth > 16) return;
      text += " ";
    } else if (c === ")") {
      if (--depth < 0) return;
    } else if (!depth && c === '"') {
      quoted = true;
      text += '""';
    } else if (!depth) text += c;
  }
  if (depth || quoted) return;
  return text.toLowerCase().replace(/[ \t]+/g, " ").replace(/ ?= ?/g, "=").split(";").map((part) => part.trim());
}

export function authenticationSpamReason(raw: Uint8Array): string {
  const results = clauses(firstResults(raw) || "");
  if (!results || !/^mx\.cloudflare\.net(?: 1)?$/.test(results[0])) return "";
  const pass = new Set<string>(), fail = new Set<string>();
  for (const clause of results.slice(1)) {
    const [verdict, ...properties] = clause.split(" ");
    const parsed = /^([a-z][a-z0-9_-]*)(?:\/\d+)?=([a-z][a-z0-9_-]*)$/.exec(verdict);
    if (!parsed || properties.some((prop) => !/^(?:reason|[a-z][\w-]*\.[\w-]+)=\S+$/.test(prop))) return "";
    if (parsed[2] === "pass") pass.add(parsed[1]);
    if (parsed[2] === "fail") fail.add(parsed[1]);
  }
  // An aligned pass protects legitimate forwarding. Don't penalize an
  // unsigned message, SPF softfail, errors or one bad signature among good ones.
  if (pass.has("dmarc")) return "";
  const failed = ["spf", "dkim"].filter((method) => fail.has(method) && !pass.has(method));
  return failed.length ? `Cloudflare reported ${failed.map((method) => method.toUpperCase()).join(" and ")} failure` : "";
}
