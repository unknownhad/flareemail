import type { Draft, FullMessage } from "./types";

export type DraftAction = "reply" | "reply-all" | "forward";

export function messageDraft(message: FullMessage, addresses: string[], action: DraftAction) {
  const outbound = message.direction === "outbound";
  const forward = action === "forward";
  const seen = new Set(action === "reply-all" ? addresses.map((address) => address.toLowerCase()) : []);
  const unique = (values: string[]) => values.filter((address) => {
    const key = address.toLowerCase();
    // Each prefilled item must still be one recipient in the compose field.
    if (!key || /[,;\s]/.test(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const target = message.reply_to || message.from_address;
  const to: string[] = [];
  const cc: string[] = [];
  if (action === "reply") {
    to.push(...unique([outbound ? message.to[0] || message.cc[0] || message.bcc?.[0] || "" : target]));
  } else if (action === "reply-all") {
    to.push(...unique(outbound ? message.to : [target]));
    cc.push(...unique(outbound ? message.cc : [...message.to, ...message.cc]));
    if (!to.length && cc.length) to.push(cc.shift()!);
  }

  const original = message.body.text || "";
  const text = original.slice(0, 40000);
  const date = new Date(message.received_at).toLocaleString();
  const subject = message.subject;
  const quote = forward
    ? `---------- Forwarded message ----------\nFrom: ${message.from_address}\nDate: ${date}\nSubject: ${subject}\n\n${text}`
    : `On ${date}, ${message.from_address} wrote:\n${text.split("\n").map((line) => `> ${line}`).join("\n")}`;
  const draft: Draft = {
    id: crypto.randomUUID(),
    from: addresses.includes(message.mailbox) ? message.mailbox : addresses[0],
    to, cc, bcc: [],
    subject: (forward ? (/^fw(?:d)?:/i.test(subject) ? subject : `Fwd: ${subject}`)
      : (/^re:/i.test(subject) ? subject : `Re: ${subject}`)).slice(0, 998),
    text: `\n\n${quote}`,
    ...(!forward && message.message_id && {
      inReplyTo: message.message_id,
      references: `${message.references_header || ""} ${message.message_id}`.trim().slice(-2000),
    }),
  };
  const notices: string[] = [];
  if (action === "reply-all") notices.push("Review To and Cc before sending. Your configured addresses and Bcc recipients are excluded.");
  if (!text.trim()) notices.push("The original has no plain text to include.");
  if (original.length > text.length) notices.push("Only the first 40,000 characters of the message are included.");
  if (forward && message.attachments.length) notices.push("Original attachments are omitted. Attach any files you want to forward.");
  return { draft, notice: notices.join(" ") };
}
