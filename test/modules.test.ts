import { createMimeMessage } from "mimetext";
import { zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { summary } from "../worker/api/common";
import { inspectMessageSafety } from "../worker/content";
import { hash } from "../worker/crypto";
import { base64, safeFilename } from "../worker/encoding";
import { consumeJobs } from "../worker/jobs";
import { authenticationSpamReason } from "../worker/mail-authentication";
import { addressList, attachmentBytes, parseInboundMessage } from "../worker/mime";
import { isIpAddress, matchesSpamRule, normalizeSpamRule } from "../worker/spam";
import { SERVICE_CATALOG, availableServices, getService } from "../shared/services";
import { roomLink, newRoom, meetOrigin } from "../src/calls/meet";
import { MAX_INLINE_IMAGE_BYTES, normalizeContentId, rasterImageInfo } from "../shared/images";
import { pngBytes } from "./image-fixture";
import { calendarText } from "../src/calendar/ical";
import { blankFile, checkPackage, outputType } from "../src/office/formats";

describe("browser Office formats", () => {
  it("opens matching nonempty templates and rejects missing, mismatched and encrypted packages", () => {
    for (const ext of ["docx", "xlsx", "pptx"]) {
      expect(() => checkPackage(blankFile(ext).buffer, ext)).not.toThrow();
      expect(() => checkPackage(new ArrayBuffer(0), ext)).toThrow("readable");
    }
    expect(() => checkPackage(blankFile("xlsx").buffer, "docx")).toThrow("readable");
    expect(() => checkPackage(Uint8Array.of(0xd0, 0xcf).buffer, "docx")).toThrow("password protected");
    expect(["odt", "ods", "odp", "doc", "xls", "ppt", "csv", "rtf"].map(outputType))
      .toEqual(["docx", "xlsx", "pptx", "docx", "xlsx", "pptx", "xlsx", "docx"]);
  });
  it("rejects a package with too many parts before starting the editor", () => {
    const parts = Object.fromEntries(Array.from({ length: 4096 }, (_, i) => [`part${i}`, new Uint8Array(0)]));
    const bytes = new Uint8Array(zipSync({ ...parts, "word/document.xml": Uint8Array.of(1) }, { level: 0 }));
    expect(() => checkPackage(bytes.buffer, "docx")).toThrow("expands beyond");
  });
  it("bounds both a single part and the whole declared expansion before opening", () => {
    // Set only the directory sizes; the test never allocates a large document.
    function packageSizes(sizes: number[]) {
      const parts = sizes.map((_, i) => [i ? `part${i}` : "word/document.xml", Uint8Array.of(1)]);
      const bytes = new Uint8Array(zipSync(Object.fromEntries(parts), { level: 0 }));
      const view = new DataView(bytes.buffer);
      let entry = view.getUint32(bytes.length - 6, true);
      for (const size of sizes) {
        view.setUint32(entry + 24, size, true);
        entry += 46 + view.getUint16(entry + 28, true);
      }
      return bytes.buffer;
    }
    const limit = 32 * 1024 * 1024;
    expect(() => checkPackage(packageSizes([limit, limit, limit]), "docx")).not.toThrow();
    expect(() => checkPackage(packageSizes([limit + 1]), "docx")).toThrow("expands beyond");
    expect(() => checkPackage(packageSizes([limit, limit, limit, 1]), "docx")).toThrow("expands beyond");
  });
});

describe("iCalendar export", () => {
  it("keeps exclusive all-day dates and escapes and folds UTF-8 event text", () => {
    const title = "Team, review; 🗓".repeat(9);
    const file = calendarText([{ id: "studio", title, version: 3, allDay: true, start: "2026-03-08", end: "2026-03-10",
      location: "One\\Two", notes: "Ideas\r\nSecond line" }]);
    expect(file).toContain("DTSTART;VALUE=DATE:20260308\r\nDTEND;VALUE=DATE:20260310\r\n");
    expect(file).toContain("SEQUENCE:2\r\n");
    expect(file).toContain("LOCATION:One\\\\Two\r\nDESCRIPTION:Ideas\\nSecond line\r\n");
    expect(file.replaceAll("\r\n ", "")).toContain(`SUMMARY:${"Team\\, review\\; 🗓".repeat(9)}\r\n`);
    for (const line of file.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  });
});

describe("encoding boundaries", () => {
  it("encodes binary data in bounded chunks", () => {
    const bytes = Uint8Array.from({ length: 20000 }, (_, index) => index % 256);
    expect(base64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
  });

  it("hashes text and bytes consistently", async () => {
    const textHash = await hash("emailflare");
    const byteHash = await hash(new TextEncoder().encode("emailflare"));
    expect(textHash).toBe(byteHash);
    expect(textHash).toBe("76cdc36c309654ab31b38213edb2c3223679134c3f3f704182dcbd696bcc415a");
  });

  it("sanitizes names and never returns malformed Unicode", () => {
    const emoji = String.fromCodePoint(0x1f600);
    expect(safeFilename('invoice"\r\n../../secret.txt')).toBe("invoice___.._.._secret.txt");
    expect(safeFilename(`${"a".repeat(179)}${emoji}tail.txt`)).toBe(`${"a".repeat(179)}${emoji}`);
    expect(safeFilename("\ud800")).toBe("\ufffd");
    expect(safeFilename("")).toBe("attachment");
  });
});

describe("MIME boundaries", () => {
  it("keeps attachment bytes exact when PostalMime returns an ArrayBuffer", async () => {
    const bytes = Uint8Array.from([0, 1, 127, 128, 254, 255]);
    const binary = String.fromCharCode(...bytes);
    const mime = createMimeMessage();
    mime.setSender("sender@example.net");
    mime.setTo("me@example.com");
    mime.setSubject("Binary attachment");
    mime.addMessage({ contentType: "text/plain", data: "body" });
    mime.addAttachment({
      filename: "bytes.bin",
      contentType: "application/octet-stream",
      encoding: "base64",
      data: btoa(binary),
    });

    const parsed = await parseInboundMessage(new TextEncoder().encode(mime.asRaw()).buffer);
    expect(parsed.attachments).toHaveLength(1);
    expect([...attachmentBytes(parsed.attachments[0])]).toEqual([...bytes]);
  });

  it("flattens regular addresses and RFC address groups", () => {
    expect(addressList([
      { name: "One", address: "one@example.net" },
      { name: "Team", group: [
        { name: "Two", address: "two@example.net" },
        { name: "Three", address: "three@example.net" },
      ] },
    ])).toEqual(["one@example.net", "two@example.net", "three@example.net"]);
  });

  it("extracts safe unsubscribe targets and counts remote resources", async () => {
    const mime = createMimeMessage();
    mime.setSender("sender@example.net");
    mime.setTo("me@example.com");
    mime.setSubject("Offers");
    mime.setHeader("List-Unsubscribe", "<https://sender.example/unsubscribe?id=1>, <javascript:alert(1)>");
    mime.addMessage({
      contentType: "text/html",
      data: '<p>Manage <a href="https://sender.example/preferences">preferences</a></p><img src="https://tracker.example/pixel" style="background:url(https://tracker.example/css)">',
    });
    const email = await parseInboundMessage(new TextEncoder().encode(mime.asRaw()).buffer);
    expect(inspectMessageSafety(email)).toEqual({
      unsubscribeLinks: [{ url: "https://sender.example/unsubscribe?id=1", source: "header" }],
      blockedRemoteCount: 2,
    });
  });
});

describe("Cloudflare mail authentication triage", () => {
  const reason = (headers: string) => authenticationSpamReason(new TextEncoder().encode(
    `${headers}\r\nFrom: writer@example.org\r\n\r\nAuthentication-Results: mx.cloudflare.net; spf=fail`));
  const field = (value: string) => `Authentication-Results: mx.cloudflare.net; ${value}`;
  it("recognizes explicit failures in the first unfolded MX field and ignores subsequent fields", () => {
    expect(reason(`${field("spf=fail smtp.mailfrom=writer@example.org;")}\r\n\tdkim=pass header.d=example.org\r\n${field("dmarc=pass")}`))
      .toBe("Cloudflare reported SPF failure");
    expect(reason("Received: from relay\r\nAuthentication-Results: MX.Cloudflare.Net 1;\r\n DKIM = fail (bad signature); spf=none"))
      .toBe("Cloudflare reported DKIM failure");
    expect(reason(field('spf=fail (test (nested; spf=pass)); dkim=fail reason="bad; dmarc=pass"')))
      .toBe("Cloudflare reported SPF and DKIM failure");
  });
  it("does not punish missing authentication, soft failures, aligned mail or valid additional signatures", () => {
    for (const value of [
      "spf=softfail; dkim=none", "spf=neutral; dkim=temperror", "spf=permerror; dkim=pass",
      "spf=pass; dkim=none", "dkim=pass", "none", "dkim=fail; dkim=pass header.d=valid.example.org",
      "spf=fail smtp.helo=example.org; spf=pass smtp.mailfrom=example.org",
      "spf=fail; dkim=pass; dmarc=pass (p=REJECT sp=QUARANTINE) header.from=example.org",
      "dkim=fail; spf=pass; dmarc=pass", 'spf=pass reason="retest; dkim=fail"', "dkim=none (spf=fail)",
    ]) expect(reason(field(value)), value).toBe("");
  });
  it("leaves malformed, non-MX, later, merged and body-only results unclassified", () => {
    for (const header of [
      "Subject: no results", `Authentication-Results: not.example.org; spf=pass\r\n${field("dkim=fail")}`,
      `Authentication-Results: invalid\r\n${field("spf=fail")}`, `${field("spf=pass")}\r\n${field("spf=fail; dkim=fail")}`,
      "Authentication-Results: mx.cloudflare.net.example.org; dkim=fail", "Received-SPF: fail",
      field("spf=fail (unfinished"), field('dkim=fail reason="unfinished'), field("spf=fail; invalid"),
      field("dkim=fail, mx.cloudflare.net; spf=pass"), field("spf=fail " + "x".repeat(17000)),
    ]) expect(reason(header)).toBe("");
  });
});

describe("spam rule boundaries", () => {
  it("normalizes fields and matches case-insensitively", () => {
    const rule = {
      id: "rule-001",
      createdAt: 1,
      ...normalizeSpamRule({ field: "sender", operator: "equals", pattern: "Sender@Example.net", action: "spam" }),
    };
    expect(matchesSpamRule(rule, { sender: "sender@example.net", subject: "hello" })).toBe(true);
    expect(isIpAddress("203.0.113.10")).toBe(true);
    expect(isIpAddress("2001:db8::1")).toBe(true);
    expect(isIpAddress("203.0.113.999")).toBe(false);
    expect(() => normalizeSpamRule({ field: "subject", operator: "equals", pattern: "sale", action: "spam" })).toThrow();
  });
});

describe("platform service catalog", () => {
  it("keeps all five active services on Cloudflare", () => {
    expect(availableServices().map((service) => service.id)).toEqual(["mail", "calendar", "calls", "drive", "office"]);
    for (const service of availableServices()) expect(service.providers).toEqual(["cloudflare"]);
    expect(getService("calendar")).toMatchObject({ status: "active", providers: ["cloudflare"] });
    expect(SERVICE_CATALOG.map((service) => service.id)).toEqual(["mail", "calendar", "calls", "drive", "office", "tasks"]);
    expect(getService("calendar")?.label).toBe("Flare Calendar");
    expect(getService("calls")?.label).toBe("Flare Calls");
    expect(getService("drive")?.label).toBe("Flare Drive");
  });
  it("limits meeting joins to room names on Cloudflare Meet", () => {
    const url = newRoom();
    expect(roomLink(url)).toBe(url);
    expect(roomLink(`${url}/room`)).toBe(url);
    expect(roomLink("abc123", true)).toBe(`${meetOrigin}/abc123`);
    expect(roomLink("Studio")).toBe("");
    for (const bad of ["//example.com/foo", `${meetOrigin}.example.com/code`, `${url}?token=example`, "new", "set-username", `${url}/other`, "room%2Fx"]) {
      expect(roomLink(bad, true)).toBe("");
    }
  });
});

describe("inline image boundaries", () => {
  it("recognizes bounded PNG and GIF dimensions", () => {
    expect(rasterImageInfo(pngBytes())).toEqual({ type: "image/png", width: 4, height: 4 });
    const gif = new Uint8Array([...new TextEncoder().encode("GIF89a"), 3, 0, 2, 0]);
    expect(rasterImageInfo(gif)).toEqual({ type: "image/gif", width: 3, height: 2 });
  });
  it("recognizes bounded JPEG and WebP headers", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 2, 0, 3, 1, 1, 0x11, 0]);
    expect(rasterImageInfo(jpeg)).toEqual({ type: "image/jpeg", width: 3, height: 2 });
    const webp = new Uint8Array(30);
    const view = new DataView(webp.buffer);
    webp.set(new TextEncoder().encode("RIFF"), 0);
    view.setUint32(4, 22, true);
    webp.set(new TextEncoder().encode("WEBPVP8X"), 8);
    view.setUint32(16, 10, true);
    webp[24] = 2;
    webp[27] = 1;
    expect(rasterImageInfo(webp)).toEqual({ type: "image/webp", width: 3, height: 2 });
  });
  it("rejects active formats, malformed headers, excessive pixels and oversized bytes", () => {
    expect(rasterImageInfo(new TextEncoder().encode('<svg onload="alert(1)"></svg>'))).toBeUndefined();
    expect(rasterImageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0xff, 0xff, 0, 0, 0, 0]))).toBeUndefined();
    expect(rasterImageInfo(new Uint8Array(MAX_INLINE_IMAGE_BYTES + 1))).toBeUndefined();
    const png = pngBytes();
    const view = new DataView(png.buffer);
    view.setUint32(16, 8193);
    expect(rasterImageInfo(png)).toBeUndefined();
    view.setUint32(16, 8192);
    view.setUint32(20, 8192);
    expect(rasterImageInfo(png)).toBeUndefined();
  });
  it("normalizes MIME Content-IDs without accepting control characters or invalid escapes", () => {
    expect(normalizeContentId("<Logo@example.net>")).toBe("logo@example.net");
    expect(normalizeContentId("CID:%3CLogo%40example.net%3E")).toBe("logo@example.net");
    expect(normalizeContentId("cid:broken%")).toBe("");
    expect(normalizeContentId("cid:logo%0a@example.net")).toBe("");
  });
});

describe("API presentation boundaries", () => {
  it("maps stored JSON recipient columns without leaking storage names", () => {
    expect(summary({
      id: "message-001",
      to_json: '["to@example.net"]',
      cc_json: "[]",
      bcc_json: '["blind@example.net"]',
      subject: "Subject",
    })).toEqual({
      id: "message-001",
      to: ["to@example.net"],
      cc: [],
      bcc: ["blind@example.net"],
      subject: "Subject",
    });
  });
});

describe("queue boundaries", () => {
  it("retries an unknown job instead of acknowledging it", async () => {
    const ack = vi.fn();
    const retry = vi.fn();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await consumeJobs({
      messages: [{
        body: { kind: "unknown", id: "message-001" },
        ack,
        retry,
      }],
    } as never, {} as never);

    expect(ack).not.toHaveBeenCalled();
    expect(retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    log.mockRestore();
  });
});
