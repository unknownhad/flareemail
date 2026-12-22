import type { Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { test, expect } from "./local-workspace";
import { meetOrigin } from "../src/calls/meet";

async function compose(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New message" });
  await dialog.getByLabel("From", { exact: true }).selectOption("team@example.org");
  await dialog.getByLabel("To", { exact: true }).fill("reader@example.net");
  await dialog.getByLabel("Subject", { exact: true }).fill("Milestone");
  await dialog.getByLabel("Message", { exact: true }).fill("Ready to review.");
  return dialog;
}

test("a failed draft save keeps the text; retry, edit and reload leave a single draft", async ({ page, workspace }) => {
  const dialog = await compose(page);
  await page.route("**/api/drafts/*", (route) => route.fulfill({ status: 503, json: { error: "Please retry." } }), { times: 1 });
  const save = dialog.getByRole("button", { name: "Save draft", exact: true });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("Please retry.");
  await expect(dialog.getByLabel("Message", { exact: true })).toHaveValue("Ready to review.");
  await save.click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: /^Drafts/ }).click();
  await page.getByRole("button", { name: /Milestone/ }).click();
  await dialog.getByLabel("Subject", { exact: true }).fill("Milestone two");
  await save.click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: /^Drafts/ }).click();
  await page.getByLabel("Filter mail domain").selectOption("example.com");
  await expect(page.getByText("No drafts")).toBeVisible();
  await page.getByLabel("Filter mail domain").selectOption("example.org");
  await expect(page.getByRole("button", { name: /Milestone two/ })).toBeVisible();
  expect(await workspace.db.prepare("SELECT count(*) n FROM drafts").first("n")).toBe(1);
  expect(workspace.jobs).toEqual([]);
});

test("a disconnected send retains the same key, draft and recipients until a confirmed retry", async ({ page, workspace }) => {
  const dialog = await compose(page);
  await dialog.getByRole("button", { name: "Cc / Bcc" }).click();
  await dialog.getByLabel("Bcc", { exact: true }).fill("reviewer@example.net");
  const keys: string[] = [];
  await page.route("**/api/send", async (route) => {
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length === 1) return route.abort();
    await route.fallback();
  });
  const send = dialog.getByRole("button", { name: "Send message" });
  await send.click();
  await expect(dialog.getByRole("alert")).toContainText("same send key");
  await expect(dialog.getByLabel("Bcc", { exact: true })).toHaveValue("reviewer@example.net");
  expect(workspace.jobs).toEqual([]);
  await send.click();
  await expect(page.getByRole("status")).toContainText("Email queued");
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(workspace.jobs).toEqual([{ kind: "send", id: expect.any(String) }]);
  await page.getByRole("button", { name: /^Sent/ }).click();
  await page.getByRole("button", { name: "Open Milestone" }).click();
  const reader = page.getByRole("article");
  await expect(reader).toContainText("Ready to review.");
  await expect(reader).toContainText("Bcc: reviewer@example.net");
  await expect(reader).toContainText("Queued");
});

test("an unrecognized send response cannot close the composer or claim success", async ({ page, workspace }) => {
  const dialog = await compose(page);
  await page.route("**/api/send", (route) => route.fulfill({ status: 202, json: {} }));
  await dialog.getByRole("button", { name: "Send message" }).click();
  await expect(dialog.getByRole("alert")).toContainText("check Sent", { ignoreCase: true });
  await expect(dialog.getByLabel("Message", { exact: true })).toHaveValue("Ready to review.");
  await expect(page.getByText(/Email queued/)).toHaveCount(0);
  expect(workspace.jobs).toEqual([]);
});

test("invalid draft list responses offer a retry without crashing the workspace", async ({ page }) => {
  await page.goto("/");
  await page.route("**/api/drafts?**", (route) => route.fulfill({ json: { drafts: null } }), { times: 1 });
  await page.getByRole("button", { name: /^Drafts/ }).click();
  await expect(page.getByRole("alert")).toContainText("draft list");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("No drafts")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("older drafts stay reachable past 100 and deleting the last one on a page moves back", async ({ page, workspace }) => {
  const insert = workspace.db.prepare("INSERT INTO drafts (id, payload_json, updated_at) VALUES (?, ?, 1000)");
  await workspace.db.batch(Array.from({ length: 101 }, (_, index) => {
    const id = `draft-${String(index).padStart(3, "0")}`;
    return insert.bind(id, JSON.stringify({
      from: "me@example.com", to: [], cc: [], bcc: [], subject: `Saved ${id}`, text: "Earlier note",
    }));
  }));
  await page.goto("/");
  await page.getByRole("button", { name: /^Drafts/ }).click();
  await expect(page.getByText("1–50 drafts")).toBeVisible();
  const next = page.getByRole("button", { name: "Next page" });
  await next.click();
  await expect(page.getByText("51–100 drafts")).toBeVisible();
  await next.click();
  await page.getByRole("button", { name: /Saved draft-000/ }).click();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Earlier note");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Discard draft" }).click();
  await expect(page.getByText("51–100 drafts")).toBeVisible();
  await expect(next).toHaveCount(0);
  await page.getByRole("button", { name: "Previous page" }).click();
  await expect(page.getByText("1–50 drafts")).toBeVisible();
  expect(await workspace.db.prepare("SELECT count(*) n FROM drafts").first("n")).toBe(100);
});

test("archiving the only message on page two returns to the first page with accurate counts", async ({ page, workspace }) => {
  const insert = workspace.db.prepare(`INSERT INTO messages(id,mailbox,direction,folder,status,subject,received_at)
    VALUES (?,'me@example.com','inbound','inbox','ready',?,1000)`);
  await workspace.db.batch(Array.from({ length: 51 }, (_, index) => {
    const n = String(index).padStart(2, "0");
    return insert.bind(`message-${n}`, `Note ${n}`);
  }));
  await page.goto("/");
  await expect(page.getByText("1–50 messages")).toBeVisible();
  await page.getByRole("checkbox", { name: "Select Note 50" }).check();
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByText("51–51 messages")).toBeVisible();
  await expect(page.getByRole("toolbar")).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Select all messages on this page" }).check();
  await page.getByRole("button", { name: "Archive selected messages" }).click();
  await expect(page.getByText("1–50 messages")).toBeVisible();
  await expect(page.getByRole("button", { name: "Inbox, 50 unread, 50 total" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Next page" })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Select Note 50" })).not.toBeChecked();
  expect(await workspace.db.prepare("SELECT id FROM messages WHERE folder='archive'").first("id")).toBe("message-00");
});

test("a partial multi-file upload reports exactly what succeeded and never submits later files", async ({ page, workspace }) => {
  const uploaded: string[] = [];
  await page.route("**/api/drive/files/*", (route) => {
    const name = route.request().headers()["x-flare-name"];
    uploaded.push(name);
    if (name === "second.txt") return route.fulfill({ status: 503, json: { error: "Storage unavailable." } });
    return route.fallback();
  });
  await page.goto("/drive");
  await page.getByLabel("Choose files").setInputFiles(["first", "second", "third"].map((name) => ({
    name: `${name}.txt`, buffer: Buffer.from(name), mimeType: "text/plain",
  })));
  await expect(page.getByRole("alert")).toContainText("second.txt: Storage unavailable. Upload stopped.");
  await expect(page.getByRole("status")).toHaveText("1 file uploaded to Drive.");
  await expect(page.getByRole("link", { name: "first.txt", exact: true })).toBeVisible();
  expect(uploaded).toEqual(["first.txt", "second.txt"]);
  expect((await workspace.bucket.list()).objects).toHaveLength(1);
  await page.reload();
  await page.getByRole("link", { name: "first.txt", exact: true }).click();
  await expect(page.getByLabel("Document text")).toHaveValue("first");
});

test("Drive stops the upload queue when a 201 response omits the file", async ({ page, workspace }) => {
  await page.goto("/drive");
  const uploads: string[] = [];
  await page.route("**/api/drive/files/*", (route) => {
    uploads.push(route.request().headers()["x-flare-name"]);
    return route.fulfill({ status: 201, json: {} });
  });
  await page.getByLabel("Choose files").setInputFiles(["first.txt", "second.txt"].map((name) => ({
    name, buffer: Buffer.from(name), mimeType: "text/plain",
  })));
  await expect(page.getByRole("alert")).toContainText("first.txt: Couldn't confirm the upload");
  await expect(page.getByText(/uploaded to Drive/)).toHaveCount(0);
  expect(uploads).toEqual(["first.txt"]);
  expect(await workspace.db.prepare("SELECT count(*) FROM drive_files").first("count(*)")).toBe(0);
});

test("a stale rename cannot overwrite a newer name, and Escape keeps the newer revision", async ({ page, workspace }) => {
  await page.goto("/drive");
  await page.getByLabel("Choose files").setInputFiles({ name: "Initial.txt", buffer: Buffer.from("original"), mimeType: "text/plain" });
  await page.getByRole("button", { name: "Rename Initial.txt" }).click();
  await page.getByLabel("File name").fill("Local.txt");
  await workspace.db.prepare("UPDATE drive_files SET name='Newer.txt',version=version+1").run();
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("file changed");
  await expect(page.getByLabel("File name")).toHaveValue("Local.txt");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Refresh drive" }).click();
  await expect(page.getByRole("link", { name: "Newer.txt", exact: true })).toBeVisible();
  expect(await workspace.db.prepare("SELECT version FROM drive_files").first("version")).toBe(2);
});

test("a truncated Drive download never attaches a partial copy or drops the message", async ({ page, workspace }) => {
  await page.goto("/drive");
  await page.getByLabel("Choose files").setInputFiles({ name: "Notes.txt", buffer: Buffer.from("original"), mimeType: "text/plain" });
  await expect(page.getByRole("link", { name: "Notes.txt", exact: true })).toBeVisible();
  const dialog = await compose(page);
  await page.route("**/api/drive/files/*/download?**", (route) =>
    route.fulfill({ body: Buffer.from("part"), contentType: "application/octet-stream" }), { times: 1 });
  await dialog.getByRole("button", { name: "Attach from Drive" }).click();
  const picker = page.getByRole("dialog", { name: "Attach from Drive" });
  const notes = picker.getByRole("button", { name: /Notes\.txt/ });
  await notes.click();
  await expect(picker.getByRole("alert")).toContainText("did not finish downloading");
  await expect(dialog.getByRole("button", { name: "Remove Notes.txt" })).toHaveCount(0);
  await notes.click();
  await expect(picker).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Remove Notes.txt" })).toBeVisible();
  await dialog.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Drafts currently save text only");
  await expect(dialog.getByLabel("Message", { exact: true })).toHaveValue("Ready to review.");
  expect(workspace.jobs).toEqual([]);
});

test("Office keeps text downloadable and can save a copy after an unconfirmed save", async ({ page, workspace }) => {
  await page.goto("/office/edit?new=txt");
  const text = page.getByLabel("Document text");
  const draft = "Keep these unsaved notes.\nSecond line.";
  await page.route("**/api/drive/files/*", (route) => route.fulfill({ status: 201, json: {} }), { times: 1 });
  await page.getByLabel("File name").fill("Planning");
  await text.fill(draft);
  const firstSave = page.waitForRequest("**/api/drive/files/*");
  await page.getByRole("button", { name: "Save to Drive" }).click();
  const firstId = (await firstSave).url().split("/").at(-1);
  await expect(page.getByRole("alert")).toContainText("Couldn't confirm the upload");
  await expect(page.locator(".edit-status")).toHaveText("Unsaved changes");
  await expect(page.getByLabel("Autosave")).not.toBeChecked();
  await expect(text).toHaveValue(draft);
  await expect(page).toHaveURL(/\/office\/edit\?new=txt$/);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  expect(await readFile(await (await download).path(), "utf8")).toBe(draft);
  await page.getByRole("button", { name: "Save a copy" }).click();
  await expect(page.locator(".edit-status")).toHaveText("Editing the saved copy");
  const copy = await workspace.db.prepare("SELECT id, name, version FROM drive_files").first();
  expect(copy).toMatchObject({ name: "Planning (copy).txt", version: 1 });
  expect(copy?.id).not.toBe(firstId);
  await page.reload();
  await expect(text).toHaveValue(draft);
});

test("Office rejects a stale save acknowledgement and retries against the original revision", async ({ page, workspace }) => {
  await page.goto("/office/edit?new=txt");
  await page.getByLabel("Autosave").uncheck();
  const text = page.getByLabel("Document text");
  const save = page.getByRole("button", { name: "Save to Drive" });
  await text.fill("Start");
  await save.click();
  await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
  const path = `/api/drive/files/${new URL(page.url()).searchParams.get("id")}`;
  const original = await page.evaluate(async (url) => (await fetch(url)).json(), path);
  await page.route(`**${path}`, (route) => route.fulfill({ json: original }), { times: 1 });
  await text.fill("Later");
  await save.click();
  await expect(page.getByRole("alert")).toContainText("Couldn't confirm the upload");
  await expect(text).toHaveValue("Later");
  await save.click();
  await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
  expect(await workspace.db.prepare("SELECT version FROM drive_files").first("version")).toBe(2);
  await page.reload();
  await expect(text).toHaveValue("Later");
});

test("Office saves a DOCX through Drive, and Mail queues a byte-for-byte copy", async ({ page, workspace }) => {
  await page.goto("/office/edit?new=docx");
  const save = page.getByRole("button", { name: "Save to Drive" });
  await expect(save).toBeEnabled({ timeout: 15000 });
  await page.getByLabel("Autosave").uncheck();
  await page.getByLabel("File name").fill("Agenda");
  await page.locator(".de-page [data-pa]").first().click();
  await page.keyboard.type("Launch review");
  await save.click();
  await expect(page.locator(".edit-status")).toHaveText("Saved to Drive");
  const key = await workspace.db.prepare("SELECT object_key FROM drive_files WHERE name='Agenda.docx'").first<string>("object_key");
  const original = Buffer.from(await (await workspace.bucket.get(key!))!.arrayBuffer());
  expect(strFromU8(unzipSync(original)["word/document.xml"])).toContain("Launch review");
  await page.getByRole("link", { name: "Flare Drive" }).click();
  await page.getByRole("button", { name: "Email Agenda.docx" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Remove Agenda.docx" })).toBeVisible();
  await dialog.getByLabel("To", { exact: true }).fill("reader@example.org");
  await dialog.getByLabel("Subject", { exact: true }).fill("Today’s meeting");
  await dialog.getByLabel("Message", { exact: true }).fill("Agenda attached.");
  await dialog.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("status")).toContainText("Email queued");
  expect(workspace.jobs).toEqual([{ kind: "send", id: expect.any(String) }]);
  const attachment = await workspace.db.prepare("SELECT object_key, size FROM attachments WHERE message_id=? AND filename='Agenda.docx'")
    .bind(workspace.jobs[0].id).first<{ object_key: string; size: number }>();
  expect(attachment?.object_key).not.toBe(key);
  expect(attachment?.size).toBe(original.length);
  const copy = await workspace.bucket.get(attachment!.object_key);
  expect(Buffer.from(await copy!.arrayBuffer()).equals(original)).toBe(true);
});

test.describe("calendar and meetings", () => {
  test.use({ timezoneId: "America/New_York", locale: "en-US" });

  test("moving an event from the second 01:30 after fall-back preserves elapsed duration", async ({ page, workspace }) => {
    await workspace.db.prepare(`INSERT INTO calendar_events VALUES (?,1,'Review','','',0,?,?)`)
      .bind(crypto.randomUUID(), "2026-11-01T06:30:00.000Z", "2026-11-01T07:30:00.000Z").run();
    await page.goto("/calendar#2026-11-01");
    const event = page.getByRole("region", { name: "Selected day" }).getByRole("button", { name: /Review/ });
    await event.click();
    const editor = page.getByRole("dialog");
    await editor.getByLabel("Title").fill("Review copy");
    await editor.getByRole("button", { name: "Save event" }).click();
    await expect(event).toContainText("Review copy");
    expect(await workspace.db.prepare("SELECT starts_at FROM calendar_events").first("starts_at")).toBe("2026-11-01T06:30:00.000Z");
    await event.click();
    await editor.getByLabel("Start date").fill("2026-11-02");
    await expect(editor.getByLabel("End time")).toHaveValue("02:30");
    await editor.getByRole("button", { name: "Save event" }).click();
    await expect(page).toHaveURL(/#2026-11-02$/);
    expect(await workspace.db.prepare("SELECT starts_at,ends_at FROM calendar_events").first()).toEqual({
      starts_at: "2026-11-02T06:30:00.000Z", ends_at: "2026-11-02T07:30:00.000Z",
    });
  });

  test("a failed second page cannot produce a partial calendar export, and retry includes every event", async ({ page, workspace }) => {
    const insert = workspace.db.prepare("INSERT INTO calendar_events VALUES (?,1,?,'','',1,'2028-02-29','2028-03-01')");
    await workspace.db.batch(Array.from({ length: 201 }, (_, i) => insert.bind(crypto.randomUUID(), `Item ${i}`)));
    await page.route("**/api/calendar/events?**offset=200", (route) =>
      route.fulfill({ status: 503, json: { error: "Page unavailable." } }), { times: 1 });
    await page.goto("/calendar#2028-02-29");
    await expect(page.getByRole("alert")).toContainText("Page unavailable.");
    const download = page.getByRole("button", { name: "Export month (.ics)" });
    await expect(download).toBeDisabled();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(download).toBeEnabled();
    const file = page.waitForEvent("download");
    await download.click();
    const text = await readFile(await (await file).path(), "utf8");
    const ids = text.split("\r\n").filter((line) => line.startsWith("UID:"));
    expect(ids).toHaveLength(201);
    expect(new Set(ids).size).toBe(201);
    expect(text).toContain("SUMMARY:Item 200\r\n");
  });

  test("moving a meeting into the repeated hour preserves both 01:30 instants", async ({ page, workspace }) => {
    await page.goto("/calendar#2026-10-31");
    await page.getByRole("button", { name: "Add event on selected day" }).click();
    const editor = page.getByRole("dialog");
    await editor.getByLabel("Title").fill("Time change");
    await editor.getByLabel("Start time").fill("01:30");
    await editor.getByLabel("Start date").fill("2026-11-01");
    await expect(editor.getByLabel("End time")).toHaveValue("01:30");
    await editor.getByRole("button", { name: "Save event" }).click();
    await expect(editor).toHaveCount(0);
    expect(await workspace.db.prepare("SELECT starts_at,ends_at FROM calendar_events").first()).toEqual({
      starts_at: "2026-11-01T05:30:00.000Z", ends_at: "2026-11-01T06:30:00.000Z",
    });
  });

  test("Calls uses the saved room for join, copy and email after editing the meeting location", async ({ page, workspace }) => {
    await page.clock.setFixedTime(new Date("2027-01-04T16:00:00Z"));
    await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => { document.body.dataset.copied = value; } },
    }));
    await page.goto("/calls");
    await page.getByRole("button", { name: "Schedule a call" }).click();
    const editor = page.getByRole("dialog");
    const proposed = await editor.getByLabel("Location").inputValue();
    const room = `${meetOrigin}/planning`;
    await editor.getByLabel("Title").fill("Planning");
    await editor.getByLabel("Location").fill(`${room}/room`);
    await editor.getByRole("button", { name: "Save event" }).click();
    const upcoming = page.getByRole("region", { name: "Upcoming calls" });
    await expect(upcoming.getByRole("link", { name: "Join call" })).toHaveAttribute("href", room);
    await expect(page.getByLabel("Meeting link", { exact: true })).toHaveValue(room);
    await expect(page.locator(".meeting-panel").getByRole("link", { name: "Join call" })).toHaveAttribute("href", room);
    await page.getByRole("button", { name: "Copy link", exact: true }).click();
    await expect(page.locator("body")).toHaveAttribute("data-copied", room);
    await page.getByRole("button", { name: "Email link", exact: true }).click();
    const message = await page.getByLabel("Message", { exact: true }).inputValue();
    expect(message).toContain(`\n${room}\n`);
    expect(message).not.toContain(proposed);
    expect(workspace.jobs).toEqual([]);
  });

  test("Calls clears the proposed room when the saved event has a plain location", async ({ page, workspace }) => {
    await page.goto("/calls");
    await page.getByRole("button", { name: "Create link" }).click();
    await page.getByRole("button", { name: "Add to calendar" }).click();
    const editor = page.getByRole("dialog");
    await editor.getByLabel("Title").fill("Reading group");
    await editor.getByLabel("Location").fill("Library");
    await editor.getByRole("button", { name: "Save event" }).click();
    await expect(editor).toHaveCount(0);
    await expect(page.getByLabel("Meeting link", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Join call" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Email link", exact: true })).toHaveCount(0);
    await expect(page.getByRole("status")).toHaveText("Event saved to your calendar.");
    expect(await workspace.db.prepare("SELECT location FROM calendar_events").first("location")).toBe("Library");
  });

  test("Calls drops ended meetings while open and falls back to manual copy if clipboard access fails", async ({ page, workspace }) => {
    await page.clock.install({ time: new Date("2027-01-04T16:59:00Z") });
    await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => { throw new Error("Clipboard unavailable"); } },
    }));
    const insert = workspace.db.prepare("INSERT INTO calendar_events VALUES (?,1,?,?,'',0,'2027-01-04T16:00:00.000Z',?)");
    await workspace.db.batch([
      insert.bind(crypto.randomUUID(), "Ending soon", `${meetOrigin}/studio/room`, "2027-01-04T17:00:00.000Z"),
      insert.bind(crypto.randomUUID(), "Still active", `${meetOrigin}/garden`, "2027-01-04T18:00:00.000Z"),
      insert.bind(crypto.randomUUID(), "In person", "Library", "2027-01-04T18:00:00.000Z"),
    ]);
    await page.goto("/calls");
    const calls = page.getByRole("region", { name: "Upcoming calls" });
    await expect(calls.getByRole("link", { name: "Join call" })).toHaveCount(2);
    await calls.getByRole("button", { name: "Copy link for Ending soon" }).click();
    await expect(page.getByRole("status")).toHaveText(`Copy this meeting link manually: ${meetOrigin}/studio`);
    await page.clock.fastForward(65000);
    await expect(calls).not.toContainText("Ending soon");
    await expect(calls.getByRole("link", { name: "Join call" })).toHaveAttribute("href", `${meetOrigin}/garden`);
    expect(workspace.jobs).toEqual([]);
  });
});
