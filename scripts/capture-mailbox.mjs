import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectPublicFile, inspectText } from "./scan-public.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const destination = resolve(root, "docs/screenshots");
// Freeze the whole tour, including the calendar, relative dates and expiry notices.
const now = Date.parse("2026-12-22T10:30:00Z");
const session = {
  owner: "owner@example.net", workspace: "owner:1", admin: true, addresses: ["me@example.com", "hello@studio.example"],
  sendingEnabled: true, maxAttachmentBytes: 10485760, version: "0.1.0",
};
const directory = {
  users: [{ id: "docs-member", login: "jordan@example.net", addresses: ["jordan@example.com"], active: true, joined: true, revision: 1 }],
  available: ["maya@example.com", "design@example.com"],
};
const inbox = [
  ["Sam Rivera", "sam@example.net", "Website refresh — ready for review", "I’ve attached the homepage sketch. Could you check how the captions look on your phone?", "hello@studio.example", 6, 1, 1],
  ["The Reading Room", "books@example.net", "January book club picks", "We’re starting the year with two short novels. Pick up a copy at the front desk on Saturday.", "me@example.com", 32, 1, 0],
  ["Studio Team", "team@studio.example", "Notes from our planning session", "We booked Studio 2 for the workshop. Maya will bring the print samples.", "hello@studio.example", 78, 0, 0],
  ["North Pier Gallery", "gallery@example.org", "Your Saturday tickets are confirmed", "Two tickets for the winter exhibition. The south entrance opens at 10 am.", "me@example.com", 105, 1, 0],
  ["Jordan Bell", "jordan@example.com", "Coffee this afternoon?", "Does three at the corner café still work? I’ll bring the new sketches.", "me@example.com", 156, 0, 0],
  ["Paper & Ink", "print@example.org", "Workshop posters are ready", "The first run is off the press. You can collect the posters any time before six.", "hello@studio.example", 215, 0, 1],
].map(([name, address, subject, snippet, mailbox, minutes, unread, starred], index) => ({
  id: `docs-message-${String(index + 1).padStart(2, "0")}`, mailbox, direction: "inbound", folder: "inbox",
  status: "ready", from_address: address, from_name: name, to: [mailbox], cc: [], subject, snippet,
  received_at: now - minutes * 60000, unread, starred, attachment_count: index === 0 ? 1 : 0,
}));
const messages = [...inbox, ...[
  ["spam", "Special offer for the studio", "Your studio has been selected for a free listing in our new directory.", "offers@example.org"],
  ["trash", "The old workshop schedule", "We’ve changed the start time. Please use the updated calendar entry.", "team@studio.example"],
].map(([folder, subject, snippet, address], i) => ({
  id: `docs-message-${11 + i}`, mailbox: "hello@studio.example", direction: "inbound", folder,
  status: "ready", from_address: address, from_name: i ? "Studio Team" : "Directory Offers",
  to: ["hello@studio.example"], cc: [], subject, snippet, received_at: now - 3600000,
  unread: 0, starred: 0, attachment_count: 0, retention_started_at: now - 3600000,
  spam_reason: folder === "spam" ? "Cloudflare reported SPF failure" : "",
}))];
const drafts = [{
  id: "docs-draft-01", from: "hello@studio.example", to: ["sam@example.net"], cc: [], bcc: [],
  subject: "Ideas for the next studio update", text: "A few things to explore next week.", updatedAt: now - 3600000,
}];
const events = [
  ["Planning session", "2026-12-22T09:30:00.000Z", "2026-12-22T10:30:00.000Z", "Studio 2", "Review the website sketches."],
  ["Coffee with Jordan", "2026-12-22T15:00:00.000Z", "2026-12-22T15:30:00.000Z", "Corner café", ""],
  ["Print samples", "2026-12-08T14:00:00.000Z", "2026-12-08T15:00:00.000Z", "", ""],
  ["Studio closed", "2026-12-12", "2026-12-14", "", ""],
  ["Send notes", "2026-12-16T10:00:00.000Z", "2026-12-16T11:00:00.000Z", "", ""],
  ["Photo shoot", "2026-12-21T11:00:00.000Z", "2026-12-21T12:30:00.000Z", "Studio 1", ""],
  ["Design review", "2026-12-23T13:00:00.000Z", "2026-12-23T14:00:00.000Z", "https://demo.orange.cloudflare.dev/example-review", ""],
  ["Project deadline", "2026-12-24", "2026-12-25", "", ""],
  ["Gallery visit", "2026-12-26T10:30:00.000Z", "2026-12-26T11:30:00.000Z", "North Pier Gallery", ""],
  ["Workshop", "2026-12-29T09:00:00.000Z", "2026-12-29T10:00:00.000Z", "https://demo.orange.cloudflare.dev/example-workshop", ""],
].map(([title, start, end, location, notes], index) => ({
  id: `example-event-${index}`, version: 1, title, start, end, allDay: start.length === 10, location, notes,
}));
const files = [
  ["Website refresh.docx", 23805], ["Studio budget.xlsx", 34671], ["Studio workshop.pptx", 1485291],
  ["Homepage sketch.png", 524310], ["Meeting notes.txt", 2784],
].map(([name, size], i) => ({
  id: `example-file-${i}`, name, size, modified: now - i * 86400000, starred: i === 0 || i === 2, version: 1, trashed: false,
}));
const html = [
  '<img src="cid:studio-banner@example.net" alt="Studio Notes: room for the next idea" width="960">',
  "<h3>Hi Alex,</h3>",
  `<p>${inbox[0].snippet}</p>`,
  "<ul><li>A clearer homepage and simpler navigation</li><li>More space for the work that matters</li><li>A quieter layout on desktop and mobile</li></ul>",
  "<p>Have a look when you have a moment. A few thoughts by Thursday would be perfect.</p>",
  "<p>Thanks,<br>Sam</p>",
].join("");
const errors = [];
let browser;

// This local UI never has a backend: even an unmocked API request is stopped
// before Vite's normal development proxy. No private configuration is loaded.
const app = await createServer({
  root,
  mode: "test",
  envDir: false,
  cacheDir: "node_modules/.vite-mailbox-capture",
  server: { host: "127.0.0.1", port: 0, strictPort: true, open: false, hmr: false },
  plugins: [{
    name: "documentation-no-backend",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!request.url?.startsWith("/api/")) return next();
        response.writeHead(503, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "Documentation capture has no mailbox backend." }));
      });
    },
  }],
});

try {
  await mkdir(destination, { recursive: true });
  await app.listen();
  const origin = new URL(app.resolvedUrls.local[0]).origin;
  browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  const desktop = { width: 1440, height: 940 };
  const context = await browser.newContext({
    viewport: desktop, deviceScaleFactor: 1,
    locale: "en-US", timezoneId: "UTC", colorScheme: "light",
    reducedMotion: "reduce", serviceWorkers: "block", acceptDownloads: false,
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date(now));
  const banner = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 960; canvas.height = 220;
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createLinearGradient(0, 0, 960, 220);
    gradient.addColorStop(0, "#153e37"); gradient.addColorStop(1, "#367967");
    ctx.fillStyle = gradient; ctx.fillRect(0, 0, 960, 220);
    ctx.fillStyle = "#b7d7c9"; ctx.font = "13px system-ui";
    ctx.fillText("STUDIO NOTES  /  DECEMBER", 38, 42);
    ctx.fillStyle = "#f3f1df"; ctx.font = "bold 40px system-ui";
    ctx.fillText("Room for the next idea.", 36, 107);
    ctx.fillStyle = "#c7ded0"; ctx.font = "17px system-ui";
    ctx.fillText("Website refresh · First look", 38, 148);
    ctx.fillStyle = "#ead6a3"; ctx.beginPath(); ctx.arc(838, 72, 64, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#82b39a"; ctx.beginPath(); ctx.moveTo(690, 220); ctx.lineTo(835, 96); ctx.lineTo(960, 220); ctx.fill();
    ctx.fillStyle = "#4b927a"; ctx.beginPath(); ctx.moveTo(780, 220); ctx.lineTo(914, 126); ctx.lineTo(1010, 220); ctx.fill();
    return canvas.toDataURL("image/png");
  });
  const attachment = {
    id: "docs-banner-01", filename: "homepage-notes.png", content_type: "image/png",
    content_id: "<studio-banner@example.net>", size: Buffer.from(banner.split(",")[1], "base64").length,
  };

  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      errors.push("A non-local browser request was blocked.");
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const method = request.method();
    const scoped = (address) => (!url.searchParams.get("domain") || address.split("@")[1] === url.searchParams.get("domain")) &&
      (!url.searchParams.get("mailbox") || address === url.searchParams.get("mailbox"));
    let data;
    if (method === "GET" && url.pathname === "/api/session") data = session;
    else if (method === "GET" && url.pathname === "/api/admin/users") data = directory;
    else if (method === "GET" && url.pathname === "/api/drive/files") data = {
      files: files.filter((file) => url.searchParams.get("view") !== "office" || !file.name.endsWith(".png")), hasMore: false,
    };
    else if (method === "GET" && url.pathname === "/api/calendar/events") data = { events, hasMore: false };
    else if (method === "GET" && url.pathname === "/api/stats") data = {
      folders: ["inbox", "sent", "archive", "spam", "trash"].map((folder) => ({
        folder, total: messages.filter((message) => scoped(message.mailbox) && message.folder === folder).length,
        unread: messages.filter((message) => scoped(message.mailbox) && message.folder === folder && message.unread).length,
      })), drafts: drafts.filter((draft) => scoped(draft.from)).length,
    };
    else if (method === "GET" && url.pathname === "/api/messages") {
      const folder = url.searchParams.get("folder");
      data = {
        messages: messages.filter((message) => scoped(message.mailbox) &&
          (folder === "all" ? !["spam", "trash"].includes(message.folder) : folder === "starred" ? message.starred : message.folder === folder)),
        hasMore: false,
      };
    } else if (method === "GET" && url.pathname === "/api/drafts") data = { drafts: drafts.filter((draft) => scoped(draft.from)) };
    else if (method === "POST" && /^\/api\/messages\/docs-message-\d+\/open$/.test(url.pathname)) {
      const message = messages.find((item) => item.id === url.pathname.split("/")[3]);
      if (message) {
        message.unread = 0; // Changes only this in-memory documentation fixture.
        data = {
          ...message, reply_to: message.from_address, message_id: "<studio-notes@example.net>", references_header: "",
          body: message.id === messages[0].id ? { html, text: "Hi Alex,\n\nThe first look at the website refresh is ready.\n\nThanks,\nSam" } : { text: message.snippet },
          attachments: message.id === messages[0].id ? [attachment] : [], unsubscribeLinks: [], blockedRemoteCount: 0,
        };
      }
    } else if (method === "GET" && url.pathname === `/api/messages/${messages[0].id}/inline/${attachment.id}`) {
      data = { dataUrl: banner, width: 960, height: 220 };
    }
    if (data === undefined) {
      errors.push("An unexpected API request was blocked. Sending, draft writes and mailbox mutations are unavailable.");
      return route.fulfill({ status: 405, contentType: "application/json", body: JSON.stringify({ error: "Not available in documentation fixtures." }) });
    }
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(data) });
  });

  async function capture(name, target = page) {
    await page.locator("body").evaluate(() => document.fonts.ready);
    expect(inspectText(await page.locator("body").innerText())).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.mouse.move(0, 0);
    const path = resolve(destination, name);
    await target.screenshot({ path, animations: "disabled", scale: "css", caret: "hide" });
    expect(inspectPublicFile(`docs/screenshots/${name}`, await readFile(path))).toEqual([]);
  }

  await page.goto(origin);
  await expect(page.locator(".mail-message-row")).toHaveCount(inbox.length);
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("light");
  await page.getByRole("heading", { name: "Inbox", exact: true }).click();
  await capture("mail-01-inbox.png");

  await page.getByRole("button", { name: "Manage users" }).click();
  const users = page.getByRole("dialog", { name: "Manage users" });
  await users.getByLabel("Cloudflare Access login").fill("maya@example.net");
  await users.getByLabel("maya@example.com").check();
  await expect(users.getByRole("button", { name: "Add user" })).toBeEnabled();
  await capture("mail-11-users.png", users);
  await users.getByRole("button", { name: "Close user management" }).click();

  for (const [label, days, file] of [["Spam", 30, "mail-12-spam.png"], ["Trash", 90, "mail-13-trash.png"]]) {
    const message = messages.find((item) => item.folder === label.toLowerCase());
    await page.getByRole("button", { name: new RegExp(`^${label}( 1)?$`) }).click();
    await page.getByRole("button", { name: `Open ${message.subject}` }).click();
    await expect(page.locator(".reader-header time")).toHaveAttribute("datetime",
      new Date(message.retention_started_at + days * 86400000).toISOString());
    if (message.spam_reason) await expect(page.getByText(message.spam_reason)).toBeVisible();
    await capture(file);
    await page.getByRole("button", { name: "Close message", exact: true }).click();
  }
  await page.getByRole("button", { name: /^Inbox,/ }).click();
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("dark");
  await page.getByRole("button", { name: `Open ${messages[0].subject}`, exact: true }).dblclick();
  await expect(page.locator(".mail-layout")).toHaveClass(/reader-expanded/);
  const reader = page.frameLocator('iframe[title="Isolated email content"]');
  const image = reader.getByRole("img", { name: "Studio Notes: room for the next idea" });
  await expect.poll(() => image.evaluate((element) => element.naturalWidth)).toBe(960);
  await page.setViewportSize({ ...desktop, height: 1160 });
  await expect(reader.getByText("Thanks,")).toBeInViewport({ ratio: 1 });
  await capture("mail-02-reader-dark.png");

  await page.getByRole("button", { name: "Close message", exact: true }).click();
  await page.setViewportSize(desktop);
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("light");
  await page.getByRole("button", { name: "Filter domain studio.example", exact: true }).click();
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.locator("#from")).toHaveValue("hello@studio.example");
  await page.getByLabel("To", { exact: true }).fill("sam@example.net");
  await page.getByRole("button", { name: "Cc / Bcc", exact: true }).click();
  await page.getByLabel("Cc", { exact: true }).fill("alex@example.net");
  await page.getByLabel("Subject", { exact: true }).fill("Re: Website refresh — ready for review");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill([
    "Hi Sam,", "", "The first look is lovely. The simpler navigation makes the work much easier to explore.", "",
    "Could we give the mobile image captions a little more room? Happy to review on Thursday.", "", "Thanks,", "Alex",
  ].join("\n"));
  await page.getByRole("heading", { name: "New message", exact: true }).click();
  await capture("mail-03-compose.png");
  await page.goto(`${origin}/calendar`);
  await expect(page.locator(".day-schedule .event-item")).toHaveCount(2);
  await capture("mail-04-calendar.png");
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.locator(".week-view .event-item")).toHaveCount(6);
  await capture("mail-09-week.png");
  await page.goto(`${origin}/calls`);
  await expect(page.getByRole("link", { name: /Workshop/ })).toBeVisible();
  await capture("mail-05-calls.png");
  await page.goto(`${origin}/drive`);
  await expect(page.locator(".file-name")).toHaveCount(files.length);
  await capture("mail-06-drive.png");
  await page.goto(`${origin}/office`);
  await expect(page.locator(".file-name")).toHaveCount(files.length - 1);
  await capture("mail-07-office.png");
  await page.locator(".create-docx").click();
  await expect(page.getByRole("button", { name: "Save to Drive" })).toBeEnabled({ timeout: 15000 });
  await page.getByLabel("Autosave").uncheck();
  await page.getByLabel("File name").fill("Website refresh");
  await page.locator(".de-page [data-pa]").first().click();
  await page.keyboard.press("Control+b");
  await page.keyboard.type("Studio notes   /   December 22");
  await page.keyboard.press("Control+b");
  for (const text of ["", "Website refresh", "", "Sam will review the new homepage with the studio on Thursday.",
    "Bring the first sketches and a phone to check the mobile layout.", "", "Next steps", "",
    "1.  Shorten the navigation labels.", "2.  Check the captions on small screens.", "3.  Send the revised sketches to Jordan."]) {
    await page.keyboard.press("Enter");
    if (text) await page.keyboard.type(text);
  }
  await expect(page.locator(".de-main")).toContainText("revised sketches");
  await expect(page.locator(".de-status").first()).toHaveText(/\b[1-9]\d+ words/);
  await capture("mail-10-editor.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  await expect(page.locator(".mail-message-row")).toHaveCount(inbox.length);
  await capture("mail-08-mobile.png");
  expect(errors).toEqual([]);
  console.log("Captured 13 local screenshots using synthetic accounts, messages, files and events. External requests, sending and backend access were blocked.");
} finally {
  await browser?.close();
  await app.close();
}
