import { expect, test, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { strFromU8, unzipSync } from "fflate";
import { driveLimit, drivePartSize, type DriveFile } from "../shared/drive";
import type { Draft, FullMessage } from "../src/types";
import type { CalendarEvent } from "../shared/calendar";
import { PNG_BASE64, PNG_DATA_URL } from "./image-fixture";
import { captureUploads } from "./browser-uploads";

async function fixtures(page: Page, sendingEnabled = true, html = '<p>Safe content</p><script>parent.alert(1)</script><img src="https://tracker.example/pixel"><a href="https://tracker.example/link">External link</a><form action="https://tracker.example/post"><input name="secret"></form>') {
  await captureUploads(page);
  const errors: string[] = [];
  const network: string[] = [];
  const sends: string[] = [];
  const saved: Draft[] = [];
  const events = new Map<string, CalendarEvent>();
  const files = new Map<string, { file: DriveFile; body: Buffer }>();
  const bulkActions: { ids: string[]; changes: Record<string, unknown> }[] = [];
  const spamRules: { id: string; field: string; operator: string; pattern: string; action: string; enabled: boolean; createdAt: number }[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => network.push(request.url()));
  const item = {
    id: "test-message-0001", mailbox: "me@example.com", direction: "inbound", folder: "inbox",
    status: "ready", from_address: "alex@example.net", from_name: "Alex Example",
    to: ["me@example.com"], cc: [], subject: "Browser test: your private inbox",
    snippet: "A fixture used only for local interface testing.",
    received_at: Date.now(), unread: 1, starred: 0, attachment_count: 1,
  };
  const full: FullMessage = {
    ...item, reply_to: "alex@example.net", message_id: "<test@example.net>", references_header: "",
    body: {
      text: "Hello from a local test fixture.\nYour mail is private.",
      html,
    },
    attachments: [{ id: "test-attachment-01", filename: "test-notes.txt", content_type: "text/plain", size: 256 }],
    unsubscribeLinks: [{ url: "https://sender.example/unsubscribe", source: "header" }],
    blockedRemoteCount: 1,
  };
  const messages = [item];
  const session = { owner: "owner@example.com", workspace: "owner:1", admin: true, addresses: ["me@example.com", "support@example.com"], sendingEnabled, maxAttachmentBytes: 10485760, version: "0.1.0" };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const inScope = (address: string) => (!url.searchParams.get("mailbox") || address === url.searchParams.get("mailbox")) &&
      (!url.searchParams.get("domain") || address.split("@")[1] === url.searchParams.get("domain"));
    let data: unknown = { ok: true };
    if (url.pathname === "/api/session") {
      data = session;
    } else if (url.pathname === "/api/drive/files") {
      const view = url.searchParams.get("view");
      data = { files: [...files.values()].map((item) => item.file).filter((file) =>
        file.trashed === (view === "trash") && (view !== "starred" || file.starred) &&
        file.name.toLowerCase().includes((url.searchParams.get("q") || "").toLowerCase())), hasMore: false };
    } else if (url.pathname.startsWith("/api/drive/files/")) {
      const id = url.pathname.split("/")[4];
      const existing = files.get(id);
      if (request.method() === "GET" && existing) {
        if (url.pathname.endsWith("/download")) return route.fulfill({ body: existing.body, contentType: "application/octet-stream" });
        data = { file: existing.file };
      } else if (request.method() === "PUT") {
        const version = Number(request.headers()["x-flare-version"]);
        if (version !== (existing?.file.version ?? 0)) return route.fulfill({ status: 409, json: { error: "This file changed or was deleted. Refresh Drive or save a copy." } });
        const body = request.postDataBuffer() ?? Buffer.alloc(0);
        const file = { id, name: decodeURIComponent(request.headers()["x-flare-name"]), version: version + 1,
          modified: Date.now(), starred: false, trashed: false, size: body.length };
        files.set(id, { file, body });
        data = { file };
      } else if (existing && request.method() === "PATCH") {
        const input = request.postDataJSON();
        Object.assign(existing.file, input, { version: existing.file.version + 1 });
        data = { file: existing.file };
      } else if (request.method() === "DELETE") files.delete(id);
      else return route.fulfill({ status: 404, json: { error: "File not found." } });
    } else if (url.pathname === "/api/calendar/events") {
      data = { events: [...events.values()].filter((event) => {
        const start = url.searchParams.get(event.allDay ? "from" : "start")!;
        const end = url.searchParams.get(event.allDay ? "to" : "end")!;
        return event.start < end && event.end > start;
      }), hasMore: false };
    } else if (url.pathname.startsWith("/api/calendar/events/")) {
      const id = url.pathname.split("/").pop()!;
      const input = request.postDataJSON();
      if (input.version !== (events.get(id)?.version ?? 0)) {
        return route.fulfill({ status: 409, json: { error: "This event changed or was deleted." } });
      }
      if (request.method() === "DELETE") events.delete(id);
      if (request.method() === "PUT") {
        const event = { ...input, id, version: input.version + 1 };
        events.set(id, event);
        data = { event };
      }
    } else if (url.pathname === "/api/stats") {
      data = {
        folders: ["inbox", "sent", "archive", "spam", "trash"].map((folder) => ({
          folder, total: messages.filter((message) => inScope(message.mailbox) && message.folder === folder).length,
          unread: messages.filter((message) => inScope(message.mailbox) && message.folder === folder && message.unread).length,
        })), drafts: saved.length,
      };
    } else if (url.pathname === "/api/spam/rules") {
      if (request.method() === "POST") {
        const input = request.postDataJSON() as { field: string; operator: string; pattern: string; action: string };
        const rule = { ...input, id: `rule-${spamRules.length + 1}`, enabled: true, createdAt: Date.now() };
        spamRules.unshift(rule);
        data = { rule };
      } else data = { rules: spamRules };
    } else if (url.pathname.startsWith("/api/spam/rules/")) {
      const id = url.pathname.split("/").pop();
      const rule = spamRules.find((entry) => entry.id === id);
      if (request.method() === "PATCH" && rule) rule.enabled = request.postDataJSON().enabled;
      if (request.method() === "DELETE") {
        const index = spamRules.findIndex((entry) => entry.id === id);
        if (index >= 0) spamRules.splice(index, 1);
      }
    } else if (url.pathname === "/api/messages") {
      const folder = url.searchParams.get("folder");
      data = {
        messages: url.searchParams.get("q") === "nothingfound" ? [] : messages.filter((message) =>
          inScope(message.mailbox) && (!url.searchParams.has("unread") || !!message.unread) &&
          (!url.searchParams.has("attachments") || message.attachment_count > 0) && (folder === "all" ? !["spam", "trash"].includes(message.folder) :
            folder === "starred" ? !!message.starred && !["spam", "trash"].includes(message.folder) : message.folder === folder)),
        hasMore: false,
      };
    } else if (url.pathname === "/api/messages/bulk") {
      const input = request.postDataJSON() as { ids: string[]; changes: Record<string, unknown> };
      bulkActions.push(input);
      for (const message of messages) {
        if (input.ids.includes(message.id)) {
          Object.assign(message, input.changes);
          message.unread = Number(message.unread);
          message.starred = Number(message.starred);
        }
      }
      data = { ok: true, updated: input.ids.length };
    } else if (/^\/api\/messages\/[^/]+(?:\/open)?$/.test(url.pathname)) {
      const message = messages.find((entry) => entry.id === url.pathname.split("/")[3])!;
      if (request.method() === "PATCH") {
        Object.assign(message, request.postDataJSON());
        message.unread = Number(message.unread);
        message.starred = Number(message.starred);
      }
      else {
        if (url.pathname.endsWith("/open") && request.method() === "POST") message.unread = 0;
        data = { ...full, ...message };
      }
    } else if (url.pathname === "/api/drafts") {
      const offset = Number(url.searchParams.get("offset"));
      const scoped = saved.filter((value) => inScope(value.from));
      data = { drafts: scoped.slice(offset, offset + 50), hasMore: scoped.length > offset + 50 };
    } else if (url.pathname.startsWith("/api/drafts/") && request.method() === "PUT") {
      saved.push({ ...request.postDataJSON(), updatedAt: Date.now() });
    } else if (url.pathname.startsWith("/api/drafts/") && request.method() === "DELETE") {
      const index = saved.findIndex(({ id }) => url.pathname.endsWith(`/${id}`));
      if (index !== -1) saved.splice(index, 1);
    } else if (url.pathname === "/api/send") {
      sends.push(request.headers()["idempotency-key"]);
      data = { id: "mock-outbound", status: "queued" };
    }
    await route.fulfill({ status: url.pathname === "/api/send" ? 202 : 200, contentType: "application/json", body: JSON.stringify(data) });
  });
  return { errors, network, sends, saved, spamRules, messages, item, full, session, bulkActions, events, files };
}

for (const width of [320, 390, 1100, 1440]) {
  test(`long sender text uses initials and does not overlap at ${width}px`, async ({ page }) => {
    const state = await fixtures(page);
    state.item.from_name = `Alex ${"LongSender".repeat(20)}`;
    state.item.subject = "A long subject ".repeat(30);
    state.item.from_address = `${"long".repeat(12)}@sender.example`;
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/");
    const row = page.locator(".mail-message-row").first();
    await expect(row.locator(".avatar")).toHaveText("AL");
    const boxes = await row.evaluate((element) => {
      const rect = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
      return { avatarRight: rect(".avatar").right, previewLeft: rect(".message-preview").left, previewRight: rect(".message-preview").right, metaLeft: rect(".message-meta").left };
    });
    expect(boxes.avatarRight).toBeLessThanOrEqual(boxes.previewLeft);
    expect(boxes.previewRight).toBeLessThanOrEqual(boxes.metaLeft);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await row.locator(".message-select").click();
    await expect(page.locator(".reader-header h2")).toContainText("A long subject");
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    expect(state.errors).toEqual([]);
  });
}

test("double-click opens a full-width reading panel with keyboard and button controls", async ({ page }) => {
  await fixtures(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  const open = page.getByRole("button", { name: "Open Browser test: your private inbox" });
  await open.dblclick();
  await expect(page.locator(".mail-layout")).toHaveClass(/reader-expanded/);
  await expect(page.getByRole("region", { name: "Inbox", exact: true })).toBeHidden();
  const reader = page.getByRole("article", { name: "Selected message" });
  expect((await reader.boundingBox())!.width).toBeGreaterThan(900);
  await expect(page.getByRole("heading", { name: "Browser test: your private inbox" })).toBeFocused();
  await page.screenshot({ path: "test-results/mailbox-expanded.png", fullPage: true });
  await page.keyboard.press("Escape");
  await expect(page.locator(".mail-layout")).not.toHaveClass(/reader-expanded/);
  await expect(open).toBeVisible();
  await page.getByRole("button", { name: "Expand message", exact: true }).click();
  await expect(page.getByRole("button", { name: "Return to split view", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Return to split view", exact: true }).click();
  await expect(open).toBeVisible();
});

test("sidebar and top bar show every configured domain and scope messages, counts and search", async ({ page }) => {
  const state = await fixtures(page);
  state.session.addresses.push("contact@second.example", "team@second.example", "mail@third.example", "mail@fourth.example");
  state.messages.push({ ...state.item, id: "test-message-0002", mailbox: "contact@second.example", subject: "Second domain private mail" });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  const domains = page.getByRole("navigation", { name: "Mail domains" });
  await expect(domains.getByRole("button", { name: "Filter domain example.com", exact: true })).toBeVisible();
  await expect(domains.getByRole("button", { name: "Filter domain second.example", exact: true })).toHaveCount(1);
  for (const name of ["example.com", "second.example", "third.example", "fourth.example"]) {
    await expect(domains.getByRole("button", { name: `Filter domain ${name}`, exact: true })).toBeInViewport({ ratio: 1 });
  }
  await expect(page.getByRole("navigation", { name: "Mailbox folders" }).getByRole("button", { name: /^Inbox/ })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: "test-results/mailbox-domains.png", fullPage: true });
  await expect(page.getByRole("combobox", { name: "Filter mail domain" })).toHaveValue("");
  await domains.getByRole("button", { name: "Filter domain second.example", exact: true }).click();
  await expect(page.locator(".mail-message-row")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Open Second domain private mail" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Filter mail domain" })).toHaveValue("second.example");
  const addresses = page.getByRole("combobox", { name: "Filter mailbox address" });
  await expect(addresses.getByRole("option", { name: "me@example.com", exact: true })).toHaveCount(0);
  await expect(addresses.getByRole("option", { name: "team@second.example", exact: true })).toHaveCount(1);
  const inbox = page.getByRole("navigation", { name: "Mailbox folders" }).getByRole("button", { name: /^Inbox/ });
  await expect(inbox.locator(".nav-count")).toHaveText("1");
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.locator("#from")).toHaveValue("contact@second.example");
  await page.getByRole("button", { name: "Save draft and close", exact: true }).click();
  const searched = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/messages" && url.searchParams.get("domain") === "second.example" && url.searchParams.get("q") === "private";
  });
  await page.getByRole("textbox", { name: "Search your mail" }).fill("private");
  await searched;
  await page.getByRole("button", { name: "Reset filters", exact: true }).click();
  await expect(page.locator(".mail-message-row")).toHaveCount(2);
  await expect(page.getByRole("combobox", { name: "Filter mail domain" })).toHaveValue("");
  expect(state.errors).toEqual([]);
});

test("mobile domain navigation clears selection and closes the menu", async ({ page }) => {
  const state = await fixtures(page);
  state.session.addresses.push("contact@second.example");
  state.messages.push({ ...state.item, id: "test-message-0002", mailbox: "contact@second.example", subject: "Other domain" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("checkbox", { name: "Select all messages on this page" }).check();
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("button", { name: "Filter domain second.example", exact: true }).click();
  await expect(page.locator(".sidebar-scrim")).toHaveCount(0);
  await expect(page.locator(".mail-message-row")).toHaveCount(1);
  await expect(page.getByRole("toolbar", { name: "Selected message actions" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test("a failed domain switch never leaves another domain's rows available for bulk actions", async ({ page }) => {
  const state = await fixtures(page);
  state.session.addresses.push("contact@second.example");
  state.messages.push({ ...state.item, id: "test-message-0002", mailbox: "contact@second.example", subject: "Other domain" });
  await page.route("**/api/messages?**", (route) => new URL(route.request().url()).searchParams.get("domain") === "second.example"
    ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Scoped mailbox unavailable." }) })
    : route.fallback());
  await page.goto("/");
  await expect(page.locator(".mail-message-row")).toHaveCount(2);
  await page.getByRole("button", { name: "Filter domain second.example", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Could not load messages", exact: true })).toBeVisible();
  await expect(page.locator(".mail-message-row")).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Select all messages on this page" })).toHaveCount(0);
  expect(state.bulkActions).toHaveLength(0);
});

test("shared navigation, compact view and keyboard date selection work across apps", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  const services = page.getByRole("navigation", { name: "Services" });
  await expect(services.getByRole("link")).toHaveCount(5);
  await expect(services.getByRole("link", { name: "Mail", exact: true })).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "Compact view" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Compact view" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".message-snippet")).toBeHidden();
  await page.goto("/calendar#2026-03-31");
  const day = page.locator(".calendar-day[aria-pressed=true]");
  await day.focus();
  await page.keyboard.press("ArrowRight");
  await expect(day).toHaveAccessibleName(/April 1, 2026/);
  await expect(day).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(day).toHaveAccessibleName(/April 8, 2026/);
  await expect(day).toBeFocused();
  expect(state.errors).toEqual([]);
});

test("Calendar moves keyboard focus across a month boundary on the first render", async ({ page }) => {
  const state = await fixtures(page);
  // Deliver the first key as soon as the grid is mounted, before the
  // initial events request can finish or a later render can move focus.
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const day = document.querySelector<HTMLButtonElement>(".calendar-day[aria-pressed=true]");
      if (!day) return;
      observer.disconnect();
      day.focus();
      day.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.goto("/calendar#2026-03-31");
  const day = page.locator(".calendar-day[aria-pressed=true]");
  await expect(day).toHaveAccessibleName(/April 1, 2026/);
  await expect(day).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(day).toHaveAccessibleName(/March 31, 2026/);
  await expect(day).toBeFocused();
  expect(state.errors).toEqual([]);
});

test("Flare Calls prepares an Orange Meets link, email and calendar event without contacting the demo", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-04-15T10:00:00Z"));
  const state = await fixtures(page);
  await page.goto("/calls");
  const join = page.getByLabel("Cloudflare Meet link or room code");
  await join.fill("https://other.example/room");
  await expect(page.getByRole("alert")).toContainText("Use a room code");
  await join.fill("sample-room");
  await expect(page.getByRole("link", { name: "Join call" })).toHaveAttribute("href", "https://demo.orange.cloudflare.dev/sample-room");
  await join.fill("");
  await page.getByRole("button", { name: "Create link" }).click();
  const link = await page.getByLabel("Meeting link", { exact: true }).inputValue();
  expect(link).toMatch(/^https:\/\/demo\.orange\.cloudflare\.dev\/flare-[a-f0-9-]{36}$/);
  await page.getByRole("button", { name: "Email link" }).click();
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(new RegExp(link));
  await page.getByRole("button", { name: "Save draft and close" }).click();
  await page.getByRole("button", { name: "Add to calendar" }).click();
  const editor = page.getByRole("dialog");
  await expect(editor.getByLabel("Location")).toHaveValue(link);
  await editor.getByLabel("Title").fill("Studio call");
  await editor.getByRole("button", { name: "Save event" }).click();
  const upcoming = page.getByRole("region", { name: "Upcoming calls" });
  await expect(upcoming.getByRole("link", { name: "Join call" })).toHaveAttribute("href", link);
  await upcoming.getByRole("button", { name: "Email link for Studio call" }).click();
  await expect(page.getByLabel("Subject", { exact: true })).toHaveValue("Studio call");
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(new RegExp(link));
  await page.getByRole("button", { name: "Save draft and close" }).click();
  await upcoming.getByRole("link", { name: /Studio call/ }).click();
  await expect(page.getByRole("link", { name: /Join call/ })).toHaveAttribute("href", link);
  expect(state.sends).toHaveLength(0);
  expect(state.network.some((url) => url.includes("demo.orange") || url.includes("/api/messages"))).toBe(false);
  expect(state.errors).toEqual([]);
});

test("Flare Drive uploads, filters, renames, restores and confirms permanent deletion", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/drive");
  await page.getByLabel("Choose files").setInputFiles({ name: "Plan.txt", buffer: Buffer.from("Project"), mimeType: "text/plain" });
  await page.getByRole("button", { name: "Star Plan.txt" }).click();
  await expect(page.getByRole("button", { name: "Star Plan.txt" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Starred", exact: true }).click();
  await page.getByRole("button", { name: "Rename Plan.txt" }).click();
  await page.getByLabel("File name").fill("Studio.txt");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Rename file" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Rename Studio.txt" })).toBeVisible();
  await page.getByLabel("Search files").fill("other");
  await expect(page.getByText("No matching files.")).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await page.getByRole("button", { name: "Move Studio.txt to Trash" }).click();
  await page.getByRole("button", { name: "Trash", exact: true }).click();
  await page.getByRole("button", { name: "Restore Studio.txt" }).click();
  await page.getByRole("button", { name: "My files", exact: true }).click();
  await page.getByRole("button", { name: "Move Studio.txt to Trash" }).click();
  await page.getByRole("button", { name: "Trash", exact: true }).click();
  await page.getByRole("button", { name: "Delete Studio.txt forever" }).click();
  await page.keyboard.press("Escape");
  expect(state.files.size).toBe(1);
  await page.getByRole("button", { name: "Delete Studio.txt forever" }).click();
  await page.getByRole("button", { name: "Delete forever", exact: true }).click();
  await expect(page.getByText("Trash is empty.")).toBeVisible();
  expect(state.files.size).toBe(0);
  expect(state.errors).toEqual([]);
});

async function selectLargeFile(page: Page, size: number) {
  await page.getByLabel("Choose files").evaluate((el: HTMLInputElement, size) => {
    const files = new DataTransfer();
    // Avoid allocating an oversized file to exercise the client-side limit.
    const file = new File([new Uint8Array(Math.min(size, 18 * 1024 ** 2))], "Sample recording.docx");
    if (file.size < size) Object.defineProperty(file, "size", { value: size });
    files.items.add(file);
    el.files = files.files;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, size);
}

test("Drive retries one part, reports progress on a phone and keeps a large document download-only", async ({ page }) => {
  const state = await fixtures(page);
  const size = 2 * drivePartSize + 27;
  const parts: number[] = [];
  let completed: unknown;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/drive/files/*/upload**", async (route) => {
    const req = route.request();
    if (req.method() === "POST") return route.fulfill({ json: { nonce: "example", uploadId: "example-upload" } });
    const number = Number(new URL(req.url()).searchParams.get("part"));
    parts.push(number);
    if (number === 1 && parts.filter((n) => n === 1).length === 1) return route.fulfill({ status: 503, json: { error: "Retry" } });
    if (number === 1) await waiting;
    return route.fulfill({ json: { etag: `part-${number}` } });
  });
  await page.route("**/api/drive/files/*/complete", (route) => {
    const req = route.request();
    completed = req.postDataJSON();
    const id = new URL(req.url()).pathname.split("/")[4];
    const file = { id, version: 1, name: decodeURIComponent(req.headers()["x-flare-name"]),
      size: Number(req.headers()["x-flare-size"]), modified: Date.now(), trashed: false, starred: false };
    state.files.set(id, { file, body: Buffer.alloc(0) });
    return route.fulfill({ json: { file } });
  });
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/drive");
  await expect(page.getByText(/Up to 10 GiB per file/)).toBeVisible();
  await selectLargeFile(page, size);
  const progress = page.getByRole("progressbar");
  await expect(progress).toHaveAttribute("value", String(drivePartSize + 27));
  await expect(page.getByRole("button", { name: "Cancel upload" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  expect(state.files.size).toBe(0);
  release();
  await expect(page.getByText("1 file uploaded to Drive.")).toBeVisible();
  await expect(progress).toHaveCount(0);
  const link = page.getByRole("link", { name: "Sample recording.docx", exact: true });
  await expect(link).toHaveAttribute("download", "Sample recording.docx");
  await expect(page.getByRole("button", { name: "Email Sample recording.docx" })).toBeDisabled();
  expect(parts.sort()).toEqual([1, 1, 2, 3]);
  expect(completed).toEqual(["part-1", "part-2", "part-3"]);
  expect([...state.files.values()][0].file.size).toBe(size);
  expect(state.errors).toEqual([]);
});

test("Drive rejects a multipart confirmation with the wrong size", async ({ page }) => {
  const state = await fixtures(page);
  const size = 2 * drivePartSize + 1;
  await page.route("**/api/drive/files/*/upload**", (route) => {
    const request = route.request();
    if (request.method() === "POST") return route.fulfill({ json: { nonce: "example", uploadId: "example-upload" } });
    return route.fulfill({ json: { etag: `part-${new URL(request.url()).searchParams.get("part")}` } });
  });
  await page.route("**/api/drive/files/*/complete", (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[4];
    const file = { id, version: 1, name: "Sample recording.docx", size: size - 1, modified: Date.now(), trashed: false, starred: false };
    return route.fulfill({ status: 201, json: { file } });
  });
  await page.goto("/drive");
  await selectLargeFile(page, size);
  await expect(page.getByRole("alert")).toContainText("Couldn't confirm the upload");
  await expect(page.getByText(/uploaded to Drive/)).toHaveCount(0);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  expect(state.errors).toEqual([]);
});

test("Drive rejects oversized files before transfer and cancels partial uploads without publishing", async ({ page }) => {
  const state = await fixtures(page);
  let aborted = false;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/drive/files/*/upload**", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ json: { nonce: "example", uploadId: "example-upload" } });
    if (route.request().method() === "DELETE") {
      aborted = true;
      return route.fulfill({ json: { ok: true } });
    }
    await waiting;
    await route.fulfill({ json: { etag: "late" } }).catch(() => {});
  });
  await page.goto("/drive");
  await selectLargeFile(page, driveLimit + 1);
  await expect(page.getByRole("alert")).toContainText("Files can be up to 10 GiB");
  expect(state.network.some((url) => url.includes("/upload"))).toBe(false);
  await selectLargeFile(page, 2 * drivePartSize + 1);
  await expect.poll(() => state.network.some((url) => url.includes("/upload?part="))).toBe(true);
  await page.getByRole("button", { name: "Cancel upload" }).click();
  release();
  await expect(page.getByText("Upload cancelled.")).toBeVisible();
  await expect.poll(() => aborted).toBe(true);
  expect(state.files.size).toBe(0);
  expect(state.network.some((url) => url.endsWith("/complete"))).toBe(false);
  expect(state.errors).toEqual([]);
});

test("Mail saves an attachment to private Drive, opens it and attaches a copy for review", async ({ page }) => {
  const state = await fixtures(page);
  const body = Buffer.from("Private project notes");
  state.full.attachments[0].size = body.length;
  await page.route("**/attachments/test-attachment-01", (route) => route.fulfill({ body, contentType: "application/octet-stream" }));
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await page.getByRole("button", { name: "Save test-notes.txt to Drive" }).click();
  await page.getByRole("link", { name: "Open in Office" }).click();
  await expect(page.getByLabel("Document text")).toHaveValue(body.toString());
  await page.getByRole("link", { name: "Flare Drive" }).click();
  await page.getByLabel("Sort files").selectOption("size");
  await page.getByLabel("Filter by file type").selectOption("notes");
  await page.getByRole("button", { name: "Email test-notes.txt" }).click();
  await expect(page.getByRole("dialog")).toContainText("test-notes.txt");
  expect(state.network.some((url) => url.includes("sort=size&kind=notes"))).toBe(true);
  expect([...state.files.values()][0].body).toEqual(body);
  expect(state.files.size).toBe(1);
  expect(state.sends).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("Compose can find and attach Drive files without sending or changing the draft on a phone", async ({ page }) => {
  const state = await fixtures(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/drive");
  await page.getByLabel("Choose files").setInputFiles({ name: "Plan.txt", buffer: Buffer.from("Plan"), mimeType: "text/plain" });
  await expect(page.getByRole("link", { name: "Plan.txt", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Mail", exact: true }).click();
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  await page.getByLabel("Subject", { exact: true }).fill("Planning notes");
  const choose = page.getByRole("button", { name: "Attach from Drive" });
  await choose.click();
  const picker = page.getByRole("dialog", { name: "Attach from Drive" });
  await picker.getByLabel("Search Drive").fill("no match");
  await expect(picker.getByText("No files found.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await choose.click();
  await picker.getByRole("button", { name: /Plan\.txt/ }).click();
  await expect(page.getByRole("button", { name: "Remove Plan.txt" })).toBeVisible();
  await expect(page.getByLabel("Subject", { exact: true })).toHaveValue("Planning notes");
  await expect(page.getByRole("button", { name: "Discard draft" })).toBeInViewport({ ratio: 1 });
  expect(state.sends).toEqual([]);
  expect(state.saved).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("Flare Office round-trips a text document through Drive and preserves conflicting edits", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/office");
  await page.getByRole("link", { name: /Text note/ }).click();
  const text = page.getByLabel("Document text");
  await text.fill("First version\nSecond line");
  await expect(text).toHaveValue("First version\nSecond line");
  await page.getByLabel("File name").fill("Planning");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status")).toHaveText("Saved to Drive");
  await page.getByRole("link", { name: "Flare Drive" }).click();
  await page.getByRole("link", { name: "Planning.txt", exact: true }).click();
  await expect(text).toHaveValue("First version\nSecond line");
  const original = [...state.files.values()][0];
  original.file.version++;
  await text.fill("Conflict");
  await page.getByRole("button", { name: "Save to Drive" }).click();
  await expect(page.getByRole("alert")).toContainText("This file changed");
  await expect(text).toHaveValue("Conflict");
  await page.getByRole("button", { name: "Save as copy" }).click();
  await expect(page.getByRole("status")).toHaveText("Editing the saved copy");
  expect(original.body.toString()).toBe("First version\nSecond line");
  expect(state.files.size).toBe(2);
  expect(state.network.some((url) => url.includes("/api/messages") || url.includes("/office-engine/"))).toBe(false);
  expect(state.errors).toEqual([]);
});

const officeFiles = [
  ["docx", ".de-page [data-pa]", "word/document.xml"],
  ["xlsx", ".de-fx-input", "xl/worksheets/sheet1.xml"],
  ["pptx", ".de-slide-frame [data-sid]", "ppt/slides/slide1.xml"],
] as const;

async function returnToEdit(page: Page) {
  await page.getByTitle("Switch to viewing").click();
  await page.getByTitle("Edit document").click();
  await expect(page.locator(".de-ebar")).toBeVisible();
}

for (const [type, field, part] of officeFiles) {
  const xml = (bytes: Buffer) => {
    const parts = unzipSync(bytes);
    return strFromU8(parts[part]) + (parts["xl/sharedStrings.xml"] ? strFromU8(parts["xl/sharedStrings.xml"]) : "");
  };

  test(`Web Office switches views and edits a real ${type} in a worker without WASM`, async ({ page }) => {
    const state = await fixtures(page);
    await page.goto(`/office/edit?new=${type}`);
    const save = page.getByRole("button", { name: "Save to Drive" });
    await expect(save).toBeEnabled({ timeout: 15000 });
    await page.getByLabel("Autosave").uncheck();
    await returnToEdit(page);
    await page.getByLabel("File name").fill("Studio");
    await page.locator(field).first().click();
    await page.keyboard.type("Studio review", { delay: 25 });
    if (type === "xlsx") {
      await expect(page.locator(".de-fx-input")).toHaveValue("Studio review");
      await page.keyboard.press("Enter");
    }
    await save.click();
    const status = page.locator(".edit-status");
    await expect(status).toHaveText("Saved to Drive");
    if (type === "xlsx") await expect(page.locator(".de-cell-sink")).toBeFocused();
    const item = [...state.files.values()][0];
    expect(item.file.name).toBe(`Studio.${type}`);
    expect(xml(item.body)).toContain("Studio review");
    await page.reload();
    await expect(save).toBeEnabled();
    await expect(page.locator(".de-main")).toContainText("Studio review");
    await returnToEdit(page);
    if (type === "docx") await expect(page.getByTitle("Paragraph style")).toBeEnabled();
    if (type === "xlsx") await expect(page.locator(".de-cell-sink")).toBeFocused();
    await save.click();
    await expect.poll(() => state.files.get(item.file.id)?.file.version).toBe(2);
    expect(xml(state.files.get(item.file.id)!.body)).toContain("Studio review");
    expect(state.network.some((url) => url.includes("/office-engine/soffice"))).toBe(false);
    expect(state.errors).toEqual([]);
  });

  test(`Web Office keeps typing in ${type} during a save and commits font size on Ctrl+S`, async ({ page }) => {
    const state = await fixtures(page);
    await page.setViewportSize({ width: 1800, height: 960 });
    await page.goto(`/office/edit?new=${type}`);
    const save = page.getByRole("button", { name: "Save to Drive" });
    const status = page.locator(".edit-status");
    await expect(save).toBeEnabled({ timeout: 15000 });
    await page.getByLabel("Autosave").uncheck();
    const input = page.locator(field).first();
    await input.click();
    await page.keyboard.type("First");
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/drive/files/*", async (route) => { await held; await route.fallback(); }, { times: 1 });
    const started = page.waitForRequest("**/api/drive/files/*");
    await save.click();
    await started;
    try {
      await expect(status).toHaveText("Saving…");
      if (type === "xlsx") {
        await input.click();
        await page.keyboard.press("End");
      }
      await page.keyboard.type("Second");
      await page.keyboard.press("Control+s");
    } finally { release(); }
    await expect(status).toHaveText("Unsaved changes");
    const current = () => [...state.files.values()][0];
    expect(xml(current().body)).toContain("First");
    expect(xml(current().body)).not.toContain("Second");
    if (type === "xlsx") {
      await expect(input).toHaveValue("FirstSecond");
      await page.keyboard.press("Enter");
      await page.keyboard.press("ArrowUp");
    } else await page.keyboard.press("Shift+Home");
    const sizeField = page.getByTitle("Font size", { exact: true });
    await sizeField.click();
    await page.keyboard.type("27");
    await expect(sizeField).toHaveValue("27");
    await page.keyboard.press("Control+s");
    await expect(status).toHaveText("Saved to Drive");
    expect(current().file.version).toBe(2);
    expect(xml(current().body)).toContain("FirstSecond");
    const size = { docx: 'w:sz w:val="54"', xlsx: 'sz val="27"', pptx: 'sz="2700"' }[type];
    const styles = strFromU8(unzipSync(current().body)[type === "xlsx" ? "xl/styles.xml" : part]);
    expect(styles).toContain(size);
    if (type === "xlsx") expect(styles).toContain('cellStyle name="Normal"');
    await page.reload();
    await expect(page.locator(".de-main")).toContainText("FirstSecond");
    expect(state.errors).toEqual([]);
  });
}

test("Web Office restores the document selection after View and keeps typing through toolbar actions", async ({ page }) => {
  const state = await fixtures(page);
  await page.setViewportSize({ width: 1880, height: 960 });
  await page.goto("/office/edit?new=docx");
  const save = page.getByRole("button", { name: "Save to Drive" });
  await expect(save).toBeEnabled({ timeout: 15000 });
  await page.getByLabel("Autosave").uncheck();
  const pages = page.locator(".de-pages");
  await expect(pages).toBeFocused();
  await page.keyboard.type("Schedule");
  await save.click();
  await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
  await expect(pages).toBeFocused();
  await page.keyboard.press("Shift+Home");
  await returnToEdit(page);
  await page.getByTitle("Bold (Ctrl+B)").click();
  await page.getByTitle("Italic (Ctrl+I)").click();
  await expect(pages.getByText("Schedule")).toHaveCSS("font-weight", "700");
  await page.keyboard.press("End");
  await page.getByLabel("Zoom in").click();
  await page.getByRole("button", { name: "Focus mode" }).click();
  await expect(pages).toBeFocused();
  await page.keyboard.press("Enter");
  await page.getByTitle("Insert table", { exact: true }).click();
  await page.locator(".de-gridpick button").nth(9).click(); // 2 × 2
  await expect(pages.locator("tr")).toHaveCount(2);
  await page.keyboard.type("Item");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Price");
  await page.getByTitle("Table", { exact: true }).click();
  await page.getByRole("option", { name: "Insert row below" }).click();
  await page.getByTitle("Undo (Ctrl+Z)").click();
  await expect(pages.locator("tr")).toHaveCount(2);
  await page.getByTitle("Redo (Ctrl+Y)").click();
  await expect(pages.locator("tr")).toHaveCount(3);
  await save.click();
  await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
  const xml = strFromU8(unzipSync([...state.files.values()][0].body)["word/document.xml"]);
  for (const text of ["Schedule", "<w:b", "<w:i", "<w:tbl>", "Item", "Price"]) expect(xml).toContain(text);
  await page.reload();
  await expect(pages.locator("tr")).toHaveCount(3);
  await expect(pages).toContainText("Price");
  expect(state.errors).toEqual([]);
});

test("Web Office saves a new link immediately and keeps its text through comments and symbols", async ({ page }) => {
  const state = await fixtures(page);
  await page.setViewportSize({ width: 1800, height: 960 });
  await page.goto("/office/edit?new=docx");
  const save = page.getByRole("button", { name: "Save to Drive" });
  const pages = page.locator(".de-pages");
  await expect(save).toBeEnabled({ timeout: 15000 });
  await page.getByLabel("Autosave").uncheck();
  await pages.locator("[data-pa]").first().click();
  await page.keyboard.type("Plan");
  await page.keyboard.press("Shift+Home");
  await page.getByTitle("Insert link").click();
  await page.locator(".de-dialog input").fill("https://example.org/plan");
  await page.getByRole("button", { name: "Apply" }).click();
  await page.keyboard.press("Control+s");
  await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
  const parts = () => unzipSync([...state.files.values()][0].body);
  expect(strFromU8(parts()["word/document.xml"])).toContain("<w:hyperlink");
  expect(strFromU8(parts()["word/_rels/document.xml.rels"])).toContain("https://example.org/plan");
  expect(strFromU8(parts()["docProps/core.xml"])).toContain("coreProperties");
  await page.getByTitle("File", { exact: true }).click();
  await page.getByRole("option", { name: "Document details" }).click();
  await expect(page.getByRole("dialog")).toContainText("Word document");
  await page.keyboard.press("Escape");
  await expect(pages).toBeFocused();
  await page.getByTestId("de-comments-toggle").click();
  await page.locator(".de-cm-panel").getByTitle("Comment on the selection").click();
  await page.locator(".de-cm-panel textarea").fill("Check dates");
  await page.keyboard.press("Control+Enter");
  await page.getByTitle("Close comments").click();
  await expect(pages).toBeFocused();
  await page.keyboard.press("End");
  await page.getByTitle("Special characters").click();
  await page.getByTitle("U+00A9").click();
  await save.click();
  await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
  expect(strFromU8(parts()["word/comments.xml"])).toContain("Check dates");
  await page.reload();
  await expect(pages).toContainText("Plan©");
  expect(state.errors).toEqual([]);
});

test("Web Office cancels a pending cell and saves a sheet rename without leaving the field", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/office/edit?new=xlsx");
  const save = page.getByRole("button", { name: "Save to Drive" });
  const status = page.locator(".edit-status");
  await expect(save).toBeEnabled({ timeout: 15000 });
  await page.getByLabel("Autosave").uncheck();
  await save.click();
  await expect(status).toHaveText("Saved to Drive");
  await returnToEdit(page);
  await expect(page.locator(".de-cell-sink")).toBeFocused();
  await page.keyboard.type("Discard");
  await expect(page.locator(".de-fx-input")).toHaveValue("Discard");
  await expect(status).toHaveText("Unsaved changes");
  await page.keyboard.press("Escape");
  await expect(status).toHaveText("Saved to Drive");
  await page.getByRole("tab").first().dblclick();
  await page.locator(".de-tab-input").fill("Overview");
  await expect(status).toHaveText("Unsaved changes");
  await page.keyboard.press("Control+s");
  await expect(status).toHaveText("Saved to Drive");
  const parts = unzipSync([...state.files.values()][0].body);
  expect(strFromU8(parts["xl/workbook.xml"])).toContain('name="Overview"');
  await page.reload();
  await expect(page.getByRole("tab", { name: "Overview" })).toBeVisible();
  await expect(page.locator(".de-fx-input")).toHaveValue("");
  expect(state.errors).toEqual([]);
});

test("Web Office lets Backspace edit text without navigating away while a slide is added", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/office/edit?new=pptx");
  const save = page.getByRole("button", { name: "Save to Drive" });
  const slides = page.locator(".de-slide-frame");
  await expect(save).toBeEnabled({ timeout: 15000 });
  await page.getByLabel("Autosave").uncheck();
  await slides.first().locator("[data-sid]").first().click();
  await page.keyboard.type("ProjectX");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Escape"); // finish text editing
  await page.keyboard.press("Escape"); // deselect the shape
  const canvas = page.locator(".de-main .de-scroll");
  await expect(canvas).toBeFocused();
  // Chromium doesn't use Backspace for history. Observe cancellation of
  // the real key event so the WebKit behavior is covered here as well.
  await canvas.evaluate((element) => {
    window.addEventListener("keydown", (event) => {
      if (event.key === "Backspace") element.setAttribute("data-backspace", String(event.defaultPrevented));
    });
  });
  await page.keyboard.press("Control+m");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Backspace");
  await expect(canvas).toHaveAttribute("data-backspace", "true");
  await expect(slides).toHaveCount(2);
  await save.click();
  await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
  await page.reload();
  await expect(slides).toHaveCount(2);
  await expect(slides.first()).toHaveText("Project");
  expect(state.errors).toEqual([]);
});

test.describe("Office touch controls", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("document tools stay reachable at 320px and in short landscape windows", async ({ page }) => {
    const state = await fixtures(page);
    await page.setViewportSize({ width: 320, height: 680 });
    await page.goto("/office/edit?new=docx");
    const save = page.getByRole("button", { name: "Save to Drive" });
    await expect(save).toBeEnabled({ timeout: 15000 });
    await page.getByLabel("Autosave").uncheck();
    const pages = page.locator(".de-pages");
    await pages.locator("[data-pa]").first().tap();
    await page.getByTitle("Switch to viewing").tap();
    const focus = page.getByRole("button", { name: "Focus mode" });
    await focus.tap();
    await page.getByTitle("Edit document").tap();
    await focus.tap();
    await expect(pages).toBeFocused();
    await page.keyboard.type("Red bean Red fruit");
    const tool = async (title: string) => {
      await page.getByTitle("More tools").tap();
      await page.getByTitle(title).tap();
    };
    await tool("Find & replace");
    await expect(page.locator(".de-ebar-more")).toHaveCount(0);
    const find = page.locator(".de-find");
    await expect(find).toBeInViewport({ ratio: 1 });
    await find.getByLabel("Find", { exact: true }).fill("Red");
    await find.getByTitle("Replace", { exact: true }).tap();
    await find.getByLabel("Replace with").fill("Blue");
    await find.getByRole("button", { name: "All", exact: true }).tap();
    await find.getByTitle("Close").tap();
    await expect(pages).toBeFocused();
    await expect(pages).toContainText("Blue bean Blue fruit");
    await page.keyboard.press("Control+End");
    await tool("Special characters");
    await expect(page.locator(".de-symbols button").last()).toBeInViewport({ ratio: 1 });
    await page.getByTitle("U+00A9").tap();
    await page.keyboard.press("Escape");
    await expect(page.locator(".de-ebar-more")).toHaveCount(0);
    await tool("Page setup");
    await expect(page.locator(".de-dialog")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(pages).toBeFocused();
    await page.setViewportSize({ width: 700, height: 320 });
    await tool("Header & footer");
    await page.locator(".de-hfd textarea").first().fill("Company");
    await page.locator(".de-dialog").getByRole("button", { name: "Apply" }).tap();
    await expect(pages).toContainText("Company");
    await expect(pages).toBeFocused();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("Edited");
    await save.tap();
    await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
    await page.reload();
    for (const text of ["Company", "Blue bean Blue fruit", "©", "Edited"]) await expect(pages).toContainText(text);
    expect(state.errors).toEqual([]);
  });

  test("Escape cancels a spreadsheet function chosen under More tools", async ({ page }) => {
    const state = await fixtures(page);
    await page.goto("/office/edit?new=xlsx");
    const save = page.getByRole("button", { name: "Save to Drive" });
    await expect(save).toBeEnabled({ timeout: 15000 });
    await page.getByTitle("More tools").tap();
    await page.getByTitle("Functions").tap();
    await page.getByRole("option", { name: "SUM", exact: true }).tap();
    await expect(page.locator(".de-ebar-more")).toHaveCount(0);
    await expect(page.locator(".de-fx-input")).toHaveValue("=SUM(");
    await expect(page.locator(".edit-status")).toHaveText("Unsaved changes");
    await page.keyboard.press("Escape");
    await expect(page.locator(".de-fx-input")).toHaveValue("");
    await expect(page.locator(".edit-status")).toHaveText("New file");
    await page.keyboard.type("42");
    await save.tap();
    await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
    const xml = strFromU8(unzipSync([...state.files.values()][0].body)["xl/worksheets/sheet1.xml"]);
    expect(xml).toContain("<v>42</v>");
    expect(xml).not.toContain("SUM");
    expect(state.errors).toEqual([]);
  });

  test("a slide can be typed in, duplicated, presented and edited again without a keyboard exit", async ({ page }) => {
    const state = await fixtures(page);
    await page.goto("/office/edit?new=pptx");
    const save = page.getByRole("button", { name: "Save to Drive" });
    await expect(save).toBeEnabled({ timeout: 15000 });
    await page.getByLabel("Autosave").uncheck();
    const titles = page.locator(".de-slide-frame [data-sid]");
    await titles.first().tap();
    await expect(page.locator(".de-txt-edit")).toBeFocused();
    await page.keyboard.type("Deck title");
    await page.getByTitle("Slide", { exact: true }).tap();
    await page.getByRole("option", { name: /Duplicate slide/ }).tap();
    await expect(page.locator(".de-slide-frame")).toHaveCount(2);
    await page.getByTitle("More tools").tap();
    await page.getByTitle("Present", { exact: true }).tap();
    await page.getByRole("option", { name: /From beginning/ }).tap();
    await expect(page.locator(".de-present")).toContainText("Deck title");
    await page.getByRole("button", { name: "Exit slideshow" }).tap();
    await expect(page.locator(".de-present")).toHaveCount(0);
    await titles.first().tap();
    await expect(page.locator(".de-txt-edit")).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.type(" updated");
    await save.tap();
    await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
    await page.reload();
    await expect(page.locator(".de-slide-frame").first()).toContainText("Deck title updated");
    await expect(page.locator(".de-slide-frame").nth(1)).toContainText("Deck title");
    expect(state.errors).toEqual([]);
  });
});

test("Web Office autosaves after typing, keeps edits after download and recovers from a conflict", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/office/edit?new=docx");
  const save = page.getByRole("button", { name: "Save to Drive" });
  await expect(save).toBeEnabled({ timeout: 15000 });
  await page.getByRole("button", { name: "Focus mode" }).click();
  await expect(page.locator(".app-switcher")).toHaveCount(0);
  await page.locator(".de-page [data-pa]").first().click();
  await page.keyboard.type("Project budget");
  const status = page.locator(".edit-status");
  await expect(status).toHaveText("Saved to Drive", { timeout: 8500 });
  const original = [...state.files.values()][0];
  const xml = (data: Buffer) => strFromU8(unzipSync(data)["word/document.xml"]);
  expect(xml(original.body)).toContain("Project budget");
  await page.getByLabel("Autosave").uncheck();
  await page.locator(".de-page [data-pa]").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" approved");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  expect(xml(readFileSync(await (await download).path()))).toContain("approved");
  await expect(status).toHaveText("Unsaved changes");
  expect(original.file.version).toBe(1);
  original.file.version++;
  await save.click();
  await expect(page.locator(".error-banner")).toContainText("This file changed");
  await page.getByRole("button", { name: "Save as copy" }).click();
  await expect(status).toHaveText("Editing the saved copy");
  expect(state.files.size).toBe(2);
  expect(xml(original.body)).not.toContain("approved");
  expect(xml([...state.files.values()][1].body)).toContain("approved");
  expect(state.errors).toEqual([]);
});

test("Web Office preserves a later edit while an earlier save is in flight", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/office/edit?new=txt");
  await page.getByLabel("Autosave").uncheck();
  const text = page.getByLabel("Document text");
  await text.fill("First text");
  let allowSave!: () => void;
  const hold = new Promise<void>((resolve) => { allowSave = resolve; });
  await page.route("**/api/drive/files/*", async (route) => { await hold; await route.fallback(); }, { times: 1 });
  await page.keyboard.press("Control+s");
  await expect(page.locator(".edit-status")).toHaveText("Saving…");
  await text.fill("Updated draft");
  allowSave();
  await expect(page.locator(".edit-status")).toHaveText("Unsaved changes");
  expect([...state.files.values()][0].body.toString()).toBe("First text");
  await page.keyboard.press("Control+s");
  await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
  expect([...state.files.values()][0].body.toString()).toBe("Updated draft");
  expect(state.errors).toEqual([]);
});

test("Office accepts Ctrl+S the instant the previous save unlocks the editor", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/office/edit?new=txt");
  await page.getByLabel("Autosave").uncheck();
  const text = page.getByLabel("Document text");
  await text.fill("First");
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/drive/files/*", async (route) => { await held; await route.fallback(); }, { times: 1 });
  try {
    await page.keyboard.press("Control+s");
    await expect(page.locator(".edit-status")).toHaveText("Saving…");
    await text.fill("Second");
    // The shortcut should use the same revision and lock state as the
    // visible button, even before the browser paints the next frame.
    await page.getByRole("button", { name: "Save to Drive" }).evaluate((button) => {
      const observer = new MutationObserver(() => {
        if (button.hasAttribute("disabled")) return;
        observer.disconnect();
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, cancelable: true }));
      });
      observer.observe(button, { attributes: true, attributeFilter: ["disabled"] });
    });
  } finally { release(); }
  await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
  expect(state.files.size).toBe(1);
  const saved = [...state.files.values()][0];
  expect(saved.file.version).toBe(2);
  expect(saved.body.toString()).toBe("Second");
  expect(state.errors).toEqual([]);
});

test("Web Office rejects expired saves and keeps a local download available", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/office/edit?new=txt");
  await page.getByLabel("Document text").fill("My draft");
  await page.route("**/api/drive/files/*", (route) => route.fulfill({ status: 401, contentType: "text/html", body: "Sign in" }));
  await page.getByRole("button", { name: "Save to Drive" }).click();
  await expect(page.getByRole("alert")).toContainText("session may have expired");
  await expect(page.getByLabel("Autosave")).not.toBeChecked();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  expect(readFileSync(await (await download).path(), "utf8")).toBe("My draft");
  expect(state.files.size).toBe(0);
  expect(state.errors).toEqual([]);
});

test("Web Office opens uploaded Markdown in both source and visual modes", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/office");
  const body = Buffer.from("# Review\n\nPlan for next month\n");
  await page.getByLabel("Choose files").setInputFiles({ name: "Plan.md", buffer: body, mimeType: "text/markdown" });
  await expect(page.getByLabel("Document text")).toHaveValue(body.toString());
  await page.getByRole("link", { name: "Visual editor" }).click();
  await expect(page.locator(".de-main")).toContainText("Plan for next month");
  await page.getByRole("button", { name: "Save to Drive" }).click();
  await expect.poll(() => [...state.files.values()][0].file.version).toBe(2);
  await page.getByRole("link", { name: "Edit source" }).click();
  await expect(page.getByLabel("Document text")).toHaveValue(body.toString());
  expect(state.errors).toEqual([]);
});

test("Web Office recovers from a stalled file download and never submits the partial file", async ({ page }) => {
  const state = await fixtures(page);
  const id = "11111111-1111-4111-8111-111111111111";
  state.files.set(id, { file: { id, name: "Delay.docx", size: 12, version: 1, modified: 0, starred: false, trashed: false }, body: Buffer.alloc(12) });
  await page.clock.install();
  let finish!: () => void;
  const hold = new Promise<void>((resolve) => { finish = resolve; });
  await page.route("**/download?version=1", async (route) => { await hold; await route.fallback(); });
  const started = page.waitForRequest("**/download?version=1");
  await page.goto(`/office/edit?id=${id}`);
  await started;
  await page.clock.fastForward(31000);
  await expect(page.getByRole("alert")).toContainText("Opening took too long");
  finish();
  await expect(page.getByRole("button", { name: "Save to Drive" })).toBeDisabled();
  await expect(page.getByRole("link", { name: "Download original" })).toBeVisible();
  expect(state.files.get(id)?.file.version).toBe(1);
  expect(state.errors).toEqual([]);
});

test("Web Office keeps broken files downloadable and never saves them as blanks", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/drive");
  await page.getByLabel("Choose files").setInputFiles({ name: "Broken.docx", buffer: Buffer.from("PK"), mimeType: "application/octet-stream" });
  await page.getByRole("link", { name: "Broken.docx", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("isn’t a readable .docx");
  await expect(page.getByRole("link", { name: "Download original" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save to Drive" })).toBeDisabled();
  expect([...state.files.values()][0].file.version).toBe(1);
  expect(state.errors).toEqual([]);
});

test("Web Office converts CSV into a separate spreadsheet and keeps raw editing available", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/drive");
  const body = Buffer.from("Fruit,Quantity\nApples,24\n");
  await page.getByLabel("Choose files").setInputFiles({ name: "Stock.csv", buffer: body, mimeType: "text/csv" });
  await page.getByRole("link", { name: "Stock.csv", exact: true }).click();
  await expect(page.locator(".de-main")).toContainText("Apples");
  await expect(page.getByRole("link", { name: "Edit source" })).toBeVisible();
  await page.getByRole("button", { name: "Save to Drive" }).click();
  await expect(page.locator(".edit-status")).toHaveText("Editing the saved copy");
  const [original, copy] = [...state.files.values()];
  expect(original.body).toEqual(body);
  expect(copy.file.name).toBe("Stock.xlsx");
  expect(copy.file.id).not.toBe(original.file.id);
  expect(state.errors).toEqual([]);
});

test("all five app tabs and mobile actions fit at 320px", async ({ page }) => {
  const state = await fixtures(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/");
  await page.getByLabel("Color theme").selectOption("dark");
  for (const name of ["Flare Calls", "Flare Drive", "Flare Office", "Flare Calendar", "Mail"]) {
    await page.getByRole("link", { name, exact: true }).click();
    const tab = page.getByRole("link", { name, exact: true });
    await expect(tab).toHaveAttribute("aria-current", "page");
    await expect(tab).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${name} at 320px`).toBeLessThanOrEqual(320);
    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  expect(state.errors).toEqual([]);
});

test("Accent choices persist across the suite and mobile Office keeps the header controls on screen", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Iris accent" }).click();
  await page.getByRole("link", { name: "Flare Office" }).click();
  await expect(page.getByRole("button", { name: "Iris accent" })).toHaveAttribute("aria-pressed", "true");
  await page.setViewportSize({ width: 320, height: 720 });
  await page.locator(".create-docx").click();
  const save = page.getByRole("button", { name: "Save to Drive" });
  await expect(save).toBeEnabled({ timeout: 15000 });
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(save).toHaveCSS("background-color", "rgb(102, 66, 197)");
  await expect(page.getByLabel("File name")).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".de-page [data-pa]").first()).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  expect(state.errors).toEqual([]);
});

test("Phone document editing starts at actual size and keeps the caret in view across a wide line", async ({ page }) => {
  const state = await fixtures(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/office/edit?new=docx");
  await expect(page.getByRole("button", { name: "Save to Drive" })).toBeEnabled({ timeout: 15000 });
  await expect(page.locator(".de-zoom")).toContainText("100%");
  await expect(page.locator(".de-pages")).toBeFocused();
  const text = "This document is ready for a review on a small screen.";
  await page.keyboard.type(text);
  const caretX = () => page.evaluate(() => getSelection()?.getRangeAt(0).getBoundingClientRect().left);
  await expect.poll(caretX).toBeLessThan(320);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Next line");
  await expect.poll(caretX).toBeGreaterThan(0);
  await page.keyboard.press("Control+s");
  await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
  await page.locator(".de-zoom span").click();
  await expect(page.locator(".de-zoom")).toContainText("Fit");
  await page.reload();
  await expect(page.locator(".de-main")).toContainText(text);
  await expect(page.locator(".de-main")).toContainText("Next line");
  expect(state.errors).toEqual([]);
});

test("an unavailable desktop engine lets the user switch to a working web editor", async ({ page }) => {
  const state = await fixtures(page);
  await page.route((url) => url.pathname.startsWith("/office-engine/"), (route) => route.fulfill({ status: 503 }));
  await page.goto("/office/edit?new=odt&desktop=1");
  await expect(page.getByRole("alert")).toContainText(/unavailable|cannot start|needs more memory/);
  await expect(page.getByRole("button", { name: "Save to Drive" })).toBeDisabled();
  await page.getByRole("link", { name: "Use web editor" }).click();
  await expect(page).toHaveURL(/\/office\/edit\?new=docx$/);
  await expect(page.getByRole("button", { name: "Save to Drive" })).toBeEnabled({ timeout: 15000 });
  expect(state.files.size).toBe(0);
  expect(state.errors).toEqual([]);
});

if (existsSync(".wrangler/flare-office-v1")) {
  // Inspect only the generated test document. Check actual edits, not just
  // a successful ZIP export or the presence of an empty content.xml entry.
  function contentXml(body: Buffer) {
    const xml = body.indexOf(Buffer.from("content.xml"));
    const header = xml - 30;
    expect(body.readUInt32LE(header)).toBe(0x04034b50);
    const data = xml + body.readUInt16LE(header + 26) + body.readUInt16LE(header + 28);
    return inflateRawSync(body.subarray(data), { maxOutputLength: 1024 * 1024 }).toString();
  }
  for (const type of ["odt", "ods", "odp"]) {
    test(`LibreOffice WASM creates, saves and reopens a real ${type} file`, { tag: "@desktop-wasm" }, async ({ page }) => {
      test.setTimeout(120000);
      const state = await fixtures(page);
      await page.goto(`/office/edit?new=${type}&desktop=1`);
      const save = page.getByRole("button", { name: "Save to Drive" });
      await expect(save).toBeEnabled({ timeout: 45000 });
      await expect(page.locator("#qtcanvas")).toBeFocused();
      await page.keyboard.type("Studio review", { delay: 45 });
      await page.keyboard.press(type === "ods" ? "Enter" : "Escape");
      await expect(page.getByRole("status")).toHaveText("Unsaved changes");
      await save.click();
      await expect(page.getByRole("status")).toHaveText("Saved to Drive", { timeout: 20000 });
      const item = [...state.files.values()][0];
      expect(item.body.subarray(0, 2).toString()).toBe("PK");
      expect(contentXml(item.body)).toContain("Studio review");
      await page.reload();
      await expect(save).toBeEnabled({ timeout: 45000 });
      await expect(page.getByRole("status")).toHaveText("Saved to Drive");
      await expect(page.locator("#qtcanvas")).toBeVisible();
      await save.click();
      await expect(page.getByRole("status")).toHaveText("Saved to Drive");
      const current = state.files.get(item.file.id)!;
      expect(current.file.version).toBe(2);
      expect(contentXml(current.body)).toContain("Studio review");
      expect(state.network.every((url) => !/^https?:/.test(url) || url.startsWith("http://127.0.0.1:"))).toBe(true);
      expect(state.errors).toEqual([]);
    });
  }
}

test.describe("Flare Calendar", () => {
  test.use({ timezoneId: "America/New_York", locale: "en-US" });

  test("weekly slots follow local time, skip the missing hour and export only the displayed week", async ({ page }) => {
    const state = await fixtures(page);
    await page.goto("/calendar#2026-03-06");
    await page.getByRole("button", { name: "Week", exact: true }).click();
    const week = page.getByRole("region", { name: "Weekly calendar" });
    await expect(week.getByRole("button", { name: "Add event Sunday, March 8 at 02:00" })).toHaveCount(0);
    await week.getByRole("button", { name: "Add event Sunday, March 8 at 10:00" }).click();
    const editor = page.getByRole("dialog");
    await expect(editor.getByLabel("Start date")).toHaveValue("2026-03-08");
    await expect(editor.getByLabel("Start time")).toHaveValue("10:00");
    await editor.getByLabel("Title").fill("Catch up");
    await editor.getByRole("button", { name: "Save event" }).click();
    await expect(week.getByRole("button", { name: /Catch up/ })).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export week (.ics)" }).click();
    const ical = readFileSync(await (await download).path(), "utf8");
    expect(ical).toContain("DTSTART:20260308T140000Z\r\n");
    expect(ical).toContain("SUMMARY:Catch up\r\n");
    await page.getByRole("button", { name: "Next week" }).click();
    await expect(week.getByRole("button", { name: /Catch up/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Export week (.ics)" })).toBeDisabled();
    await page.setViewportSize({ width: 320, height: 720 });
    await page.getByRole("button", { name: "Previous week" }).click();
    await expect(week.getByRole("button", { name: /Catch up/ })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    expect(state.errors).toEqual([]);
  });

  test("month, day and agenda support timed events, reloads, editing and confirmed deletion", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-03-06T14:15:00Z"));
    const state = await fixtures(page);
    await page.goto("/");
    await page.getByRole("link", { name: "Flare Calendar" }).click();
    await expect(page).toHaveURL(/\/calendar$/);
    await expect(page.getByRole("heading", { name: "March 2026" })).toBeVisible();
    await page.getByRole("button", { name: /Sunday, March 8, 2026/ }).click();
    await page.getByRole("button", { name: "Add event on selected day" }).click();
    const editor = page.getByRole("dialog");
    await expect(editor.getByLabel("Start date")).toHaveValue("2026-03-08");
    await editor.getByLabel("Title").fill("Team check-in");
    await editor.getByLabel("Start time").fill("02:30");
    await editor.getByLabel("End time").fill("04:00");
    await editor.getByRole("button", { name: "Save event" }).click();
    await expect(editor.getByRole("alert")).toContainText("does not exist");
    expect(state.events.size).toBe(0);
    await editor.getByLabel("Start time").fill("01:30");
    await editor.getByLabel("End time").fill("03:30");
    await editor.getByLabel("Location").fill("Main office");
    await editor.getByLabel("Notes").fill('<img src="https://tracker.example/test">');
    await editor.getByRole("button", { name: "Save event" }).click();
    const item = page.locator(".day-schedule .event-item");
    await expect(item).toContainText("Team check-in");
    await expect(item).toContainText("Main office");
    await expect(item.locator("img")).toHaveCount(0);
    expect([...state.events.values()][0]).toMatchObject({ version: 1, start: "2026-03-08T06:30:00.000Z", end: "2026-03-08T07:30:00.000Z" });
    await page.reload();
    await expect(item).toContainText("Team check-in");
    await item.click();
    await editor.getByLabel("Title").fill("Planning");
    await editor.getByRole("button", { name: "Save event" }).click();
    await expect(item).toContainText("Planning");
    expect(state.events.size).toBe(1);
    await page.getByRole("button", { name: "Agenda" }).click();
    await page.locator(".month-agenda .event-item").click();
    await editor.getByRole("button", { name: "Delete", exact: true }).click();
    await editor.getByRole("button", { name: "Keep event" }).click();
    expect(state.events.size).toBe(1);
    await editor.getByRole("button", { name: "Delete", exact: true }).click();
    await editor.getByRole("button", { name: "Delete event" }).click();
    await expect(page.getByText("No events this month.")).toBeVisible();
    expect(state.events.size).toBe(0);
    await page.getByRole("link", { name: "Mail", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
    expect(state.network.some((url) => url.includes("tracker.example"))).toBe(false);
    expect(state.errors).toEqual([]);
  });

  test("create from mail copies only the subject and keeps all-day events on their dates across months", async ({ page }) => {
    const state = await fixtures(page, false);
    await page.goto("/");
    await page.locator(".message-select").click();
    await page.getByRole("button", { name: "Add to calendar" }).click();
    const editor = page.getByRole("dialog");
    await expect(editor.getByLabel("Title")).toHaveValue(state.item.subject);
    await expect(editor.getByLabel("Notes")).toHaveValue("");
    await editor.getByLabel("All day").check();
    await editor.getByLabel("Start date").fill("2028-02-29");
    await editor.getByLabel("End date").fill("2028-03-02");
    await editor.getByRole("button", { name: "Save event" }).click();
    await page.getByRole("link", { name: "View calendar" }).click();
    await expect(page.locator(".day-schedule .event-item")).toContainText(state.item.subject);
    expect([...state.events.values()][0]).toMatchObject({ allDay: true, start: "2028-02-29", end: "2028-03-03" });
    await page.getByRole("button", { name: "Next month" }).click();
    await page.getByRole("button", { name: /March 2, 2028, 1 event/ }).click();
    await expect(page.locator(".day-schedule .event-item")).toContainText("All day");
    await page.getByRole("button", { name: /March 3, 2028, 0 events/ }).click();
    await expect(page.getByText("No events on this day.")).toBeVisible();
    await page.getByRole("button", { name: "Agenda" }).click();
    await expect(page.locator(".month-agenda .event-item")).toHaveCount(1);
    await page.getByRole("button", { name: "Previous month" }).click();
    await expect(page.locator(".month-agenda .event-item")).toHaveCount(1);
    expect(state.sends).toHaveLength(0);
    expect(state.errors).toEqual([]);
  });

  test("failed calendar loads are retriable; stale edits preserve the user's input", async ({ page }) => {
    const state = await fixtures(page);
    await page.route("**/api/calendar/events?**", (route) => route.fulfill({ status: 503, json: { error: "Calendar unavailable." } }));
    await page.goto("/calendar#2027-04-13");
    await expect(page.getByRole("alert")).toContainText("Calendar unavailable.");
    await expect(page.getByText("No events on this day.")).toHaveCount(0);
    await page.unroute("**/api/calendar/events?**");
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByRole("button", { name: "Add event", exact: true }).click();
    const editor = page.getByRole("dialog");
    await editor.getByLabel("Title").fill("Lunch");
    await editor.getByRole("button", { name: "Save event" }).click();
    await page.locator(".day-schedule .event-item").click();
    const event = [...state.events.values()][0];
    event.version++;
    await editor.getByLabel("Title").fill("Edited here");
    await editor.getByRole("button", { name: "Save event" }).click();
    await expect(editor.getByRole("alert")).toContainText("This event changed");
    await expect(editor.getByLabel("Title")).toHaveValue("Edited here");
    expect(event.title).toBe("Lunch");
    expect(state.network.some((url) => url.includes("/api/messages"))).toBe(false);
  });

  test("mobile dark calendar and form fit a narrow viewport", async ({ page }) => {
    const state = await fixtures(page);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto("/calendar#2026-09-21");
    await page.getByLabel("Color theme").selectOption("dark");
    await expect(page.getByText("No events on this day.")).toBeVisible();
    const toolbar = page.locator(".calendar-toolbar");
    await expect(toolbar.getByRole("button", { name: "Next month" })).toBeInViewport({ ratio: 1 });
    await expect(toolbar.getByRole("button", { name: "New event" })).toBeInViewport({ ratio: 1 });
    expect(await toolbar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    expect(await overflow()).toBe(false);
    await page.locator(".calendar-add").click();
    const editor = page.getByRole("dialog");
    await expect(editor).toHaveCSS("background-color", "rgb(27, 35, 52)");
    expect(await editor.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
    await editor.getByLabel("Title").fill("Meeting".repeat(23));
    await editor.getByRole("button", { name: "Save event" }).click();
    await expect(page.locator(".day-schedule .event-item")).toBeVisible();
    expect(await overflow()).toBe(false);
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page.getByRole("link", { name: "Mail", exact: true }).click();
    await expect(page.locator(".inbox-stats")).toHaveText("1 unread · 1 total");
    expect(state.errors).toEqual([]);
  });
});

test("attached CID images render inside the sandbox without external requests", async ({ page }) => {
  const state = await fixtures(page, true, '<p>An attached image</p><img src="cid:logo@example.net" alt="Attached logo"><img src="cid:LOGO%40example.net" alt="Repeated logo">');
  state.full.attachments.push({ id: "inline-logo-0001", filename: "logo.png", content_type: "image/png", content_id: "<logo@example.net>", size: 75 });
  const previews: string[] = [];
  await page.route("**/api/messages/*/inline/*", async (route) => {
    previews.push(new URL(route.request().url()).pathname);
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ dataUrl: PNG_DATA_URL, width: 4, height: 4 }) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  const image = frame.getByRole("img", { name: "Attached logo" });
  await expect(image).toHaveAttribute("src", PNG_DATA_URL);
  await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(4);
  await expect(frame.getByRole("img", { name: "Repeated logo" })).toHaveAttribute("src", PNG_DATA_URL);
  expect(previews).toEqual(["/api/messages/test-message-0001/inline/inline-logo-0001"]);
  await expect(page.locator("iframe")).toHaveAttribute("sandbox", "");
  await expect(page.locator("iframe")).toHaveAttribute("credentialless", "");
  expect(state.network.some((url) => url.includes("tracker.example"))).toBe(false);
  expect(state.errors).toEqual([]);
});

test("inline previews are limited to the per-message byte budget", async ({ page }) => {
  const html = Array.from({ length: 9 }, (_, index) => `<img src="cid:logo-${index}@example.net" alt="Logo ${index}">`).join("");
  const state = await fixtures(page, true, html);
  state.full.attachments = Array.from({ length: 9 }, (_, index) => ({
    id: `inline-logo-${String(index).padStart(4, "0")}`, filename: `${index}.png`, content_type: "image/png", size: 1048576, content_id: `<logo-${index}@example.net>`,
  }));
  const previews: string[] = [];
  await page.route("**/api/messages/*/inline/*", async (route) => {
    previews.push(route.request().url());
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ dataUrl: PNG_DATA_URL, width: 4, height: 4 }) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.frameLocator('iframe[title="Isolated email content"]').locator("img")).toHaveCount(8);
  expect(previews).toHaveLength(8);
  expect(previews.some((url) => url.endsWith("0008"))).toBe(false);
});

test("raster data images render without contacting external hosts", async ({ page }) => {
  const state = await fixtures(page, true, `<p>A data image</p><img src="${PNG_DATA_URL}" alt="Embedded image">`);
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  const image = page.frameLocator('iframe[title="Isolated email content"]').getByRole("img", { name: "Embedded image" });
  await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(4);
  expect(state.network.some((url) => url.startsWith("https://"))).toBe(false);
});

test("formatted images appear when an already-open processing message becomes ready", async ({ page }) => {
  const state = await fixtures(page, true, "");
  state.item.status = "pending";
  state.full.body.text = "";
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.locator(".plain-message")).toContainText("Processing");
  state.item.status = "ready";
  state.full.body.html = `<p>Processed message</p><img src="${PNG_DATA_URL}" alt="Ready image">`;
  state.full.body.text = "Processed message";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.getByText("Processed message", { exact: true })).toBeVisible();
  await expect.poll(() => frame.getByRole("img", { name: "Ready image" }).evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(4);
});

test("external images require consent, omit referrers, and keep known trackers blocked", async ({ page, context, baseURL }) => {
  const html = [
    '<p>A newsletter</p><img src="https://images.example.net/banner.png" alt="Newsletter banner" width="320" height="80">',
    '<img src="https://tracker.example/pixel" width="1" height="1">',
    '<img src="https://images.example.net/hidden.gif" style="display:none">',
    '<p style="background:url(https://tracker.example/background)">Text</p>',
  ].join("");
  const state = await fixtures(page, true, html);
  await context.addCookies([
    { name: "mailbox_session", value: "local-only", url: baseURL! },
    { name: "sender_session", value: "synthetic", domain: "images.example.net", path: "/", secure: true, sameSite: "None" },
  ]);
  const loaded: { url: string; headers: Record<string, string>; frame: string }[] = [];
  await page.route("https://images.example.net/**", async (route) => {
    loaded.push({ url: route.request().url(), headers: await route.request().allHeaders(), frame: route.request().frame().url() });
    await route.fulfill({ contentType: "image/png", body: Buffer.from(PNG_BASE64, "base64") });
  });
  await page.goto("/");
  const open = page.getByRole("button", { name: "Open Browser test: your private inbox" });
  await open.click();
  await expect(page.getByRole("button", { name: "Load external images", exact: true })).toBeVisible();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.getByText("External image blocked: Newsletter banner", { exact: true })).toBeVisible();
  await expect(page.getByText(/Your browser may send cookies/)).toBeVisible();
  expect(loaded).toHaveLength(0);
  await page.getByRole("button", { name: "Load external images", exact: true }).click();
  const image = frame.getByRole("img", { name: "Newsletter banner" });
  await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(4);
  expect(loaded).toHaveLength(1);
  expect(loaded[0].frame).toBe("about:srcdoc");
  const iframe = page.locator('iframe[title="Isolated email content"]');
  await expect(iframe).toHaveAttribute("sandbox", "");
  await expect(iframe).toHaveAttribute("referrerpolicy", "no-referrer");
  // Firefox and WebKit don't implement credentialless frames. All engines
  // require consent and warn that third-party cookies may be sent.
  if (await iframe.evaluate((element) => "credentialless" in element)) {
    expect(await frame.locator("body").evaluate(() => (window as Window & { credentialless?: boolean }).credentialless)).toBe(true);
  }
  expect(loaded[0].headers.referer).toBeUndefined();
  // Only the image host's own cookie may appear after explicit consent.
  expect([undefined, "sender_session=synthetic"]).toContain(loaded[0].headers.cookie);
  expect(loaded[0].headers.authorization).toBeUndefined();
  expect(loaded[0].headers["cf-access-jwt-assertion"]).toBeUndefined();
  expect(state.network.some((url) => url.includes("tracker.example") || url.includes("hidden.gif"))).toBe(false);
  await page.getByRole("button", { name: "Block external images", exact: true }).click();
  await expect(frame.locator("img[src^='https:']")).toHaveCount(0);
  await page.getByRole("button", { name: "Close message", exact: true }).click();
  await open.click();
  await expect(page.getByRole("button", { name: "Load external images", exact: true })).toBeVisible();
  await expect(frame.locator("img[src^='https:']")).toHaveCount(0);
  expect(state.errors).toEqual([]);
});

test("remote consent does not enable private-address images, active URLs, forms or scripts", async ({ page }) => {
  const html = [
    '<img src="https://images.example.net/banner.png" alt="Allowed banner">',
    '<img src="https://127.0.0.1/private"><img src="https://192.168.1.5/private"><img src="https://[::1]/private">',
    '<img src="https://localhost/private"><img src="https://localhost./private"><img src="https://router.internal/private"><img src="https://user:pass@images.example.net/secret">',
    '<img src="javascript:parent.__imageProbe=1" onerror="parent.__imageProbe=2">',
    '<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">',
    '<img src="https://team.cloudflareaccess.com/cdn-cgi/access/logout">',
    '<div data-flare-image-url="https://tracker.example/forced">Inert marker</div>',
    '<img data-flare-image-id="0" data-flare-image-url="https://tracker.example/forged" src="javascript:alert(1)">',
    '<noscript><img src="https://tracker.example/noscript"></noscript><template><img src="https://tracker.example/template"></template>',
    '<form action="https://tracker.example/post"><input name="secret"></form><script>parent.__imageProbe=3</script>',
  ].join("");
  const state = await fixtures(page, true, html);
  const requests: string[] = [];
  await page.route("https://images.example.net/**", async (route) => {
    requests.push(route.request().url());
    await route.fulfill({ contentType: "image/png", body: Buffer.from(PNG_BASE64, "base64") });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await page.getByRole("button", { name: "Load external images", exact: true }).click();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.locator("img")).toHaveCount(1);
  await expect.poll(() => frame.getByRole("img", { name: "Allowed banner" }).evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(4);
  expect(requests).toEqual(["https://images.example.net/banner.png"]);
  await expect(frame.locator("body script,body form,body input,body iframe,body svg,body [onerror],body [onclick]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & { __imageProbe?: number }).__imageProbe)).toBeUndefined();
  expect(state.errors).toEqual([]);
});

test("an unsupported inline preview fails safely and mail stays readable", async ({ page }) => {
  const state = await fixtures(page, true, '<p>Readable content</p><img src="cid:logo@example.net" alt="Unsupported attachment">');
  state.full.attachments.push({ id: "inline-logo-0001", filename: "logo.svg", content_type: "image/svg+xml", content_id: "<logo@example.net>", size: 100 });
  await page.route("**/api/messages/*/inline/*", (route) => route.fulfill({
    status: 415, contentType: "application/json", body: JSON.stringify({ error: "This image format cannot be previewed." }),
  }));
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByRole("status")).toContainText("Attached image preview unavailable");
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.getByText("Readable content", { exact: true })).toBeVisible();
  await expect(frame.locator("img")).toHaveCount(0);
  await expect(page.getByRole("link").filter({ hasText: "logo.svg" })).toBeVisible();
});

test("large newsletter tables wrap within the full-width sandbox", async ({ page }) => {
  await fixtures(page, true, `<table width="2000"><tr><td>${"UnbrokenNewsletterText".repeat(80)}</td><td>Second column</td></tr></table>`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).dblclick();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.getByText("Second column", { exact: true })).toBeVisible();
  expect(await frame.locator("html").evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test("Flaremail branding and dark theme persist without storing mailbox data", async ({ page }) => {
  const state = await fixtures(page);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await expect(page).toHaveTitle("Flaremail");
  await expect(page.getByRole("link", { name: "Flaremail inbox" })).toContainText("flaremail");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator(".mail-layout")).toHaveCSS("background-color", "rgb(27, 35, 52)");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByRole("button", { name: "Plain text", exact: true })).toBeVisible();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.locator("body")).toHaveCSS("background-color", "rgb(27, 35, 52)");
  await expect(frame.getByText("Safe content", { exact: true })).toBeVisible();
  await expect(frame.locator("script,img[src^='https:'],a[href],form,input")).toHaveCount(0);
  await page.screenshot({ path: "test-results/mailbox-dark.png", fullPage: true });
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("light");
  await expect(frame.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("dark");
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Color theme" })).toHaveValue("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({ "flaremail.theme": "dark" });
  expect(state.network.some((url) => url.includes("tracker.example"))).toBe(false);
  expect(state.errors).toEqual([]);
});

test("system theme follows OS changes while an explicit preference does not", async ({ page }) => {
  await fixtures(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const theme = page.getByRole("combobox", { name: "Color theme" });
  await expect(theme).toHaveValue("system");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await theme.selectOption("dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await theme.selectOption("system");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("appearance updates during startup reach the first workspace render", async ({ page }) => {
  const state = await fixtures(page);
  // Simulate another tab changing preferences after the initial storage
  // read, while the workspace is still waiting for its session.
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector(".gate-screen")) return;
      observer.disconnect();
      for (const [key, newValue] of [["flaremail.theme", "dark"], ["flaremail.accent", "Ocean"]]) {
        localStorage.setItem(key, newValue);
        window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage }));
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.goto("/");
  await expect(page.getByLabel("Color theme")).toHaveValue("dark");
  await expect(page.getByRole("button", { name: "Ocean accent" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("html")).toHaveAttribute("data-accent", "Ocean");
  expect(state.errors).toEqual([]);
});

test("theme changes synchronize across tabs", async ({ page, context }) => {
  await fixtures(page);
  await page.goto("/");
  const other = await context.newPage();
  await fixtures(other);
  await other.goto("/");
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("dark");
  await expect(other.getByRole("combobox", { name: "Color theme" })).toHaveValue("dark");
  await expect(other.locator("html")).toHaveAttribute("data-theme", "dark");
  await other.getByRole("button", { name: "Iris accent" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-accent", "Iris");
  await other.getByRole("combobox", { name: "Color theme" }).selectOption("light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await other.close();
});

test("theme controls remain usable when browser storage is unavailable", async ({ page }) => {
  const state = await fixtures(page);
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => { throw new DOMException("Storage blocked", "SecurityError"); };
    Storage.prototype.setItem = () => { throw new DOMException("Storage blocked", "SecurityError"); };
  });
  await page.goto("/");
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("button", { name: "Open Browser test: your private inbox" })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("dark theme and actions fit mobile reading, compose and spam rules", async ({ page }) => {
  const state = await fixtures(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("dark");
  await page.getByRole("button", { name: "More actions for Browser test: your private inbox" }).click();
  await expect(page.getByRole("menu")).toHaveCSS("background-color", "rgb(27, 35, 52)");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("button", { name: "Spam rules", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCSS("background-color", "rgb(27, 35, 52)");
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.getByRole("button", { name: "Close spam rules" }).click();
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  expect(state.errors).toEqual([]);
});

test("expired Access sessions offer sign-in instead of an empty mailbox", async ({ page }) => {
  await fixtures(page);
  await page.route("**/api/session", (route) => {
    expect(route.request().headers()["x-requested-with"]).toBe("XMLHttpRequest");
    return route.fulfill({ status: 401, contentType: "text/html", body: "Sign in required" });
  });
  await page.goto("/");
  await expect(page.getByText("Your session may have expired. Reload this page to sign in again.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload & sign in" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No messages", exact: true })).toHaveCount(0);
});

test("opening an unread message marks it read in the mailbox and list", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  const row = page.locator(".message-row").first();
  const inboxNav = page.locator('nav[aria-label="Mailbox folders"] button').filter({ hasText: "Inbox" });
  await expect(row).toHaveClass(/unread/);
  await expect(page.locator(".inbox-stats")).toHaveText("1 unread · 1 total");
  await expect(inboxNav.locator(".nav-count")).toHaveText("1");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByRole("heading", { name: "Browser test: your private inbox" })).toBeVisible();
  await expect.poll(() => state.item.unread).toBe(0);
  await expect(row).not.toHaveClass(/unread/);
  await expect(row.locator(".unread-dot")).toHaveCount(0);
  await expect(inboxNav.locator(".nav-count")).toHaveText("0");
  await expect(page.locator(".inbox-stats")).toHaveText("0 unread · 1 total");
  await page.getByRole("button", { name: "Mark as unread", exact: true }).click();
  await expect(row).toHaveClass(/unread/);
  await expect(inboxNav.locator(".nav-count")).toHaveText("1");
  await expect(page.getByRole("article", { name: "Selected message" })).toHaveCount(0);
  await page.reload();
  await expect(row).toHaveClass(/unread/);
});

test("empty inbox has a zero badge and unavailable counts do not imply zero mail", async ({ page }) => {
  const state = await fixtures(page);
  state.messages.length = 0;
  await page.goto("/");
  await expect(page.locator(".inbox-count")).toHaveText("0");
  await expect(page.locator(".inbox-stats")).toHaveText("0 unread · 0 total");
  await page.route("**/api/stats**", (route) => route.fulfill({ status: 503, json: { error: "Unavailable" } }));
  await page.getByRole("button", { name: "Refresh mailbox" }).click();
  await expect(page.locator(".inbox-stats")).toHaveText("Counts unavailable");
  await expect(page.locator(".inbox-count")).toHaveText("–");
});

test("message filters combine, leave counts intact and keep a just-opened message readable", async ({ page }) => {
  const state = await fixtures(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  state.messages.push({ ...state.item, id: "read-test-message", subject: "Earlier", unread: 0 });
  state.messages.push({ ...state.item, id: "plain-test-message", subject: "Brief", attachment_count: 0 });
  await page.goto("/");
  await expect(page.locator(".inbox-stats")).toHaveText("2 unread · 3 total");
  for (const theme of ["dark", "light"]) {
    await page.getByLabel("Color theme").selectOption(theme);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const rows = page.locator(".mail-message-row");
    await expect(rows).toHaveCount(3);
    // WebKit can return the previous inherited sender color until the
    // first paint after the theme change, even with reduced motion on.
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const styles = await rows.evaluateAll((rows) => {
      const luminance = (color: string) => {
        const [r, g, b] = color.match(/[\d.]+/g)!.map((channel) => {
          const value = Number(channel) / (color.startsWith("color(srgb") ? 1 : 255);
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return rows.map((row) => {
        const bg = getComputedStyle(row).backgroundColor;
        const background = luminance(bg === "rgba(0, 0, 0, 0)" ? getComputedStyle(row.closest(".mail-layout")!).backgroundColor : bg);
        const contrast = [...row.querySelectorAll(".sender-name, .message-snippet, .unread-label, strong, time")].map((el) => {
          const text = luminance(getComputedStyle(el).color);
          return (Math.max(background, text) + 0.05) / (Math.min(background, text) + 0.05);
        });
        return { bg, weight: Number(getComputedStyle(row.querySelector("strong")!).fontWeight), contrast: Math.min(...contrast) };
      });
    });
    expect(styles[0].weight).toBeGreaterThan(styles[1].weight);
    expect(styles[0].bg).not.toBe(styles[1].bg);
    for (const row of styles) expect(row.contrast).toBeGreaterThanOrEqual(4.5);
  }
  await page.getByRole("button", { name: "Unread", exact: true }).click();
  await expect(page.locator(".mail-message-row")).toHaveCount(2);
  await page.getByRole("button", { name: "Attachments", exact: true }).click();
  await expect(page.locator(".mail-message-row")).toHaveCount(1);
  await expect(page.locator(".inbox-count")).toHaveText("2");
  await page.locator(".message-select").click();
  await expect(page.getByRole("heading", { name: "No matching messages" })).toBeVisible();
  await expect(page.getByRole("article")).toBeVisible();
  await expect(page.locator(".inbox-stats")).toHaveText("1 unread · 3 total");
  await page.getByRole("button", { name: "Clear message filters" }).click();
  await expect(page.locator(".mail-message-row")).toHaveCount(3);
  expect(state.errors).toEqual([]);
});

test("reply all removes own aliases and duplicate addresses; forward omits blind copies and attachments", async ({ page }) => {
  const state = await fixtures(page);
  state.item.to.push("jordan@example.net");
  state.full.cc = ["support@example.com", "Jordan@example.net", "sam@example.org"];
  Object.assign(state.item, { cc: state.full.cc });
  state.full.bcc = ["blind@example.net"];
  await page.goto("/");
  await page.locator(".message-select").click();
  await page.getByRole("button", { name: "Reply all" }).click();
  await expect(page.locator("#to")).toHaveValue("alex@example.net");
  await expect(page.locator("#cc")).toHaveValue("jordan@example.net, sam@example.org");
  await expect(page.locator("#bcc")).toHaveValue("");
  await page.getByRole("button", { name: "Save draft and close" }).click();
  await page.getByRole("button", { name: "Forward", exact: true }).click();
  await expect(page.locator("#to")).toHaveValue("");
  await expect(page.locator("#subject")).toHaveValue(`Fwd: ${state.item.subject}`);
  await expect(page.locator(".compose-text")).toHaveValue(/Hello from a local test fixture/);
  await expect(page.locator(".compose-text")).not.toHaveValue(/blind@example.net/);
  await expect(page.locator(".compose-notice")).toContainText("Original attachments are omitted");
  expect(state.sends).toHaveLength(0);
});

test("right-click actions mark spam without opening the message", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Message actions" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Mark as read", exact: true })).toBeFocused();
  await page.getByRole("menuitem", { name: "Move to spam", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No messages", exact: true })).toBeVisible();
  expect(state.item.folder).toBe("spam");
  expect(state.item.unread).toBe(1);
  expect(state.network.some((url) => url.endsWith("/open"))).toBe(false);
  expect(state.errors).toEqual([]);
});

test("select all marks only the current page read, then moves selected messages to trash", async ({ page }) => {
  const state = await fixtures(page);
  state.messages.push({ ...state.item, id: "test-message-0002", subject: "Second message" });
  state.messages.push({ ...state.item, id: "test-message-0003", subject: "Other mailbox", mailbox: "support@example.com" });
  await page.goto("/");
  await page.getByLabel("Filter mailbox address").selectOption("me@example.com");
  await expect(page.locator(".message-row")).toHaveCount(2);
  await page.getByRole("checkbox", { name: "Select all messages on this page" }).check();
  await page.getByRole("toolbar", { name: "Selected message actions" }).getByRole("button", { name: "Mark as read", exact: true }).click();
  await expect(page.locator(".message-row.unread")).toHaveCount(0);
  expect(state.messages.map((message) => message.unread)).toEqual([0, 0, 1]);
  expect(state.bulkActions[0]).toEqual({ ids: ["test-message-0001", "test-message-0002"], changes: { unread: false } });
  await page.getByRole("checkbox", { name: "Select all messages on this page" }).check();
  await page.getByRole("toolbar", { name: "Selected message actions" }).getByRole("button", { name: "Move to trash", exact: true }).click();
  await expect(page.locator(".message-row")).toHaveCount(0);
  expect(state.messages.map((message) => message.folder)).toEqual(["trash", "trash", "inbox"]);
  await page.getByRole("button", { name: /^Trash/ }).click();
  await expect(page.locator(".message-row")).toHaveCount(2);
  expect(state.errors).toEqual([]);
});

test("context actions apply to the checked selection, but not an unchecked row", async ({ page }) => {
  const state = await fixtures(page);
  state.messages.push({ ...state.item, id: "test-message-0002", subject: "Second message" });
  state.messages.push({ ...state.item, id: "test-message-0003", subject: "Third message" });
  await page.goto("/");
  await page.getByRole("checkbox", { name: "Select Browser test: your private inbox", exact: true }).check();
  await page.getByRole("checkbox", { name: "Select Second message", exact: true }).check();
  await page.getByRole("button", { name: "Open Second message", exact: true }).click({ button: "right" });
  await expect(page.getByRole("menu")).toContainText("2 selected messages");
  await page.getByRole("menuitem", { name: "Mark as read", exact: true }).click();
  await expect(page.locator(".message-row.unread")).toHaveCount(1);
  await page.getByRole("checkbox", { name: "Select Second message", exact: true }).check();
  await page.getByRole("button", { name: "Open Third message", exact: true }).click({ button: "right" });
  await expect(page.getByRole("menu")).toContainText("1 selected message");
  await page.getByRole("menuitem", { name: "Move to trash", exact: true }).click();
  await expect(page.locator(".message-row")).toHaveCount(2);
  expect(state.messages.map((message) => message.folder)).toEqual(["inbox", "inbox", "trash"]);
});

test("mobile actions menu supports keyboard dismissal and stays inside the viewport", async ({ page }) => {
  await fixtures(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const more = page.getByRole("button", { name: "More actions for Browser test: your private inbox" });
  await more.click();
  const menu = page.getByRole("menu", { name: "Message actions" });
  await expect(menu).toBeVisible();
  const bounds = await menu.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "Move to trash", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Mark as read", exact: true }).click();
  await expect(page.locator(".message-row")).not.toHaveClass(/unread/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test("bulk failures retain the selection and never claim success", async ({ page }) => {
  const state = await fixtures(page);
  await page.route("**/api/messages/bulk", (route) => route.fulfill({
    status: 503, contentType: "application/json", body: JSON.stringify({ error: "Bulk update unavailable." }),
  }));
  await page.goto("/");
  await page.getByRole("checkbox", { name: "Select all messages on this page" }).check();
  await page.getByRole("toolbar").getByRole("button", { name: "Move to trash", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Bulk update unavailable.");
  await expect(page.getByRole("checkbox", { name: "Select Browser test: your private inbox", exact: true })).toBeChecked();
  expect(state.item.folder).toBe("inbox");
  expect(state.bulkActions).toHaveLength(0);
  await expect(page.locator(".toast")).toHaveCount(0);
});

test("changing folders clears bulk selection", async ({ page }) => {
  await fixtures(page);
  await page.goto("/");
  await page.getByRole("checkbox", { name: "Select all messages on this page" }).check();
  await expect(page.getByRole("toolbar")).toContainText("1 selected");
  await page.getByRole("navigation", { name: "Mailbox folders" }).getByRole("button", { name: /^Archive$/ }).click();
  await expect(page.getByRole("toolbar")).toHaveCount(0);
  await page.getByRole("button", { name: /^Inbox/ }).click();
  await expect(page.getByRole("checkbox", { name: "Select Browser test: your private inbox", exact: true })).not.toBeChecked();
});

test("bulk archiving updates counts and a restored message stays read without extra open requests", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByRole("checkbox", { name: "Select all messages on this page" }).check();
  await page.getByRole("button", { name: "Archive selected messages" }).click();
  await expect(page.locator(".inbox-stats")).toHaveText("0 unread · 0 total");
  const folders = page.getByRole("navigation", { name: "Mailbox folders" });
  await folders.getByRole("button", { name: "Archive 1" }).click();
  await page.locator(".message-select").click();
  await expect(page.getByRole("article")).toBeVisible();
  const refreshed = page.waitForResponse((response) => response.url().includes("/api/messages?folder=archive"));
  await page.getByRole("button", { name: "Refresh mailbox" }).click();
  await refreshed;
  await page.getByRole("button", { name: "Move to Inbox" }).click();
  await expect(page.getByRole("article")).toHaveCount(0);
  await folders.getByRole("button", { name: /^Inbox/ }).click();
  await expect(page.locator(".inbox-stats")).toHaveText("0 unread · 1 total");
  expect(state.network.filter((url) => url.endsWith("/open"))).toHaveLength(1);
});

test("desktop reading, HTML isolation, reply, sending and server-side draft", async ({ page }) => {
  const state = await fixtures(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByRole("heading", { name: "Browser test: your private inbox" })).toBeVisible();
  await page.getByRole("button", { name: "Plain text", exact: true }).click();
  await expect(page.locator(".plain-message")).toContainText("Hello from a local test fixture.");
  await page.getByRole("button", { name: "HTML", exact: true }).click();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.getByText("Safe content", { exact: true })).toBeVisible();
  await expect(frame.locator("script,img[src^='https:'],a[href],form,input,iframe")).toHaveCount(0);
  await expect(page.locator("iframe")).toHaveAttribute("sandbox", "");
  await page.screenshot({ path: "test-results/mailbox-desktop.png", fullPage: true });
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.locator("#to")).toHaveValue("alex@example.net");
  await expect(page.locator("#subject")).toHaveValue("Re: Browser test: your private inbox");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Email queued");
  expect(state.sends).toHaveLength(1);
  expect(state.sends[0]).toMatch(/^[a-z0-9-]{36}$/);
  await page.getByRole("button", { name: /^Compose/ }).click();
  await page.locator("#to").fill("new@example.net");
  await page.locator("#subject").fill("A browser-only draft");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Draft text in a mock request.");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.saved).toHaveLength(1);
  expect(state.network.some((url) => url.includes("tracker.example"))).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  expect(state.errors).toEqual([]);
});

test("hostile and malformed HTML remains inert inside the sandbox", async ({ page }) => {
  const hostile = [
    '<svg onload="parent.__emailflareProbe=1"><a xlink:href="javascript:parent.__emailflareProbe=2">x</a></svg>',
    '<math><mtext><table><mglyph><style><img src="https://tracker.example/mxss" onerror="parent.__emailflareProbe=3">',
    '<form action="https://tracker.example/post"><input name="token"><button onclick="parent.__emailflareProbe=4">Submit</button></form>',
    '</body><script>parent.__emailflareProbe=5</script><iframe srcdoc="<script>parent.__emailflareProbe=6</script>"></iframe>',
  ].join("");
  const state = await fixtures(page, true, hostile);
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByRole("button", { name: "Plain text", exact: true })).toBeVisible();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.locator("body script,body iframe,body form,body input,body button,body svg,body math,body style")).toHaveCount(0);
  await expect(frame.locator("body [href],body [src],body [srcdoc],body [onload],body [onclick],body [onerror]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & { __emailflareProbe?: number }).__emailflareProbe)).toBeUndefined();
  expect(state.network.some((url) => url.includes("tracker.example"))).toBe(false);
  expect(state.errors).toEqual([]);
});

test("shows privacy findings and validated unsubscribe choices without fetching them", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByText("Detected 1 remote resource. External images require your permission; other remote content stays blocked.", { exact: true })).toBeVisible();
  await expect(page.getByText("Unsubscribe options", { exact: true })).toBeVisible();
  const unsubscribe = page.getByRole("link", { name: "Open unsubscribe page" });
  await expect(unsubscribe).toHaveAttribute("href", "https://sender.example/unsubscribe");
  expect(state.network.some((url) => url.includes("sender.example/unsubscribe"))).toBe(false);
  expect(state.errors).toEqual([]);
});

test("mobile navigation, compose and reading fit the viewport", async ({ page }) => {
  const state = await fixtures(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByRole("heading", { name: "Browser test: your private inbox" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.getByRole("button", { name: "Close message", exact: true }).click();
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  // clientWidth and innerWidth use the same integer CSS pixels, even at
  // fractional desktop scaling. Check for clipped content inside as well.
  expect(await page.getByRole("dialog").evaluate((element) =>
    element.clientWidth <= innerWidth && element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: "test-results/mailbox-mobile.png", fullPage: true });
  expect(state.errors).toEqual([]);
});

test("search empty state and locked outbound sending", async ({ page }) => {
  const state = await fixtures(page, false);
  await page.goto("/");
  await page.getByRole("textbox", { name: "Search your mail" }).fill("nothingfound");
  await expect(page.getByRole("heading", { name: "No matching messages" })).toBeVisible();
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeDisabled();
  expect(state.sends).toHaveLength(0);
  expect(state.errors).toEqual([]);
});

test("new mail appears on the ten-second refresh without a page reload", async ({ page }) => {
  await page.clock.install();
  const state = await fixtures(page);
  state.messages.length = 0;
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No messages", exact: true })).toBeVisible();
  state.messages.push(state.item);
  await page.clock.fastForward(10000);
  await expect(page.getByRole("button", { name: "Open Browser test: your private inbox" })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("returning to the tab refreshes mail and newly enabled sending", async ({ page }) => {
  const state = await fixtures(page, false);
  state.messages.length = 0;
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No messages", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeDisabled();
  state.messages.push(state.item);
  state.session.sendingEnabled = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Save draft and close", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open Browser test: your private inbox" })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("a failed mail request is shown as an error, never as an empty inbox", async ({ page }) => {
  const state = await fixtures(page);
  await page.route("**/api/messages?**", (route) => route.fulfill({
    status: 503, contentType: "application/json", body: JSON.stringify({ error: "Temporary connection failure." }),
  }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Could not load messages" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No messages", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("another domain can be filtered and replies use that mailbox's From address", async ({ page }) => {
  const state = await fixtures(page);
  state.session.addresses.push("contact@second.example");
  state.item.mailbox = "contact@second.example";
  state.item.to = ["contact@second.example"];
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Open Browser test: your private inbox" })).toBeVisible();
  const filtered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/messages" && url.searchParams.get("mailbox") === "contact@second.example";
  });
  await page.getByLabel("Filter mailbox address").selectOption("contact@second.example");
  await filtered;
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.locator("#from")).toHaveValue("contact@second.example");
  expect(state.errors).toEqual([]);
});

test("search keeps the selected mailbox filter and searches across folders", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByLabel("Filter mailbox address").selectOption("me@example.com");
  const searched = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/messages" && url.searchParams.get("q") === "private" &&
      url.searchParams.get("folder") === "all" && url.searchParams.get("mailbox") === "me@example.com";
  });
  await page.getByRole("textbox", { name: "Search your mail" }).fill("private");
  await searched;
  await expect(page.getByRole("heading", { name: "Search results", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open Browser test: your private inbox" })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("empty drafts and compose use descriptive labels", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Drafts", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No drafts", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveAttribute("placeholder", "Write your message…");
  expect(state.errors).toEqual([]);
});

test("discarding a saved draft requires confirmation and updates the draft count", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^Compose/ }).click();
  await page.getByLabel("Subject", { exact: true }).fill("Temporary notes");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await page.getByRole("button", { name: "Drafts 1" }).click();
  await page.locator(".message-row").click();
  const discard = page.getByRole("button", { name: "Discard draft" });
  page.once("dialog", (dialog) => dialog.dismiss());
  await discard.click();
  await expect(discard).toBeVisible();
  expect(state.saved).toHaveLength(1);
  page.once("dialog", (dialog) => dialog.accept());
  await discard.click();
  await expect(page.getByRole("heading", { name: "No drafts" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Drafts", exact: true })).toBeVisible();
  expect(state.saved).toHaveLength(0);
});

test("spam rules are manageable without leaving the private mailbox", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Spam rules", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Spam rules", exact: true })).toBeVisible();
  await page.getByLabel("Value").fill("sender@example.net");
  await page.getByRole("dialog").getByLabel("Action").selectOption("reject");
  await page.getByRole("button", { name: "Add rule", exact: true }).click();
  await expect(page.getByText("sender@example.net", { exact: true })).toBeVisible();
  expect(state.spamRules).toHaveLength(1);
  await page.getByRole("button", { name: "Delete Sender email rule" }).click();
  await expect(page.getByText("No spam rules yet.", { exact: true })).toBeVisible();
  expect(state.errors).toEqual([]);
});
