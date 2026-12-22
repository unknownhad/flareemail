import { readdir } from "node:fs/promises";

const origin = process.argv[2] || "https://inbox.example.com";
if (!/^https:\/\/[a-z0-9.-]+$/.test(origin)) throw new Error("Pass the HTTPS mailbox origin without a trailing slash.");
const paths = ["/", "/favicon.svg", "/api/session", "/api/messages", "/api/drafts", "/api/messages/aaaaaaaa/raw", "/api/messages/aaaaaaaa/attachments/aaaaaaaa", "/api/messages/aaaaaaaa/inline/aaaaaaaa"];
paths.push("/api/admin/users", "/api/stats", "/api/spam/rules", "/calendar", "/api/calendar/events", "/calls", "/drive", "/office", "/office/edit", "/office/edit?new=docx",
  "/office/edit?new=odt&desktop=1", "/office-thread.js", "/office-notices.txt", "/api/drive/files",
  "/api/drive/files/11111111-1111-4111-8111-111111111111/download",
  "/api/drive/files/11111111-1111-4111-8111-111111111111/upload",
  "/api/drive/files/11111111-1111-4111-8111-111111111111/complete");
for (const dir of ["assets", "office-engine"]) {
  const files = await readdir(new URL(`../dist/${dir}/`, import.meta.url)).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return dir === "office-engine" ? ["soffice.js", "soffice.wasm.0.bin"] : [];
  });
  for (const file of files) paths.push(`/${dir}/${encodeURIComponent(file)}`);
}
let failed = false;
for (const path of paths) {
  const response = await fetch(`${origin}${path}`, { redirect: "manual" });
  const blocked = [301, 302, 303, 307, 308, 401, 403, 503].includes(response.status);
  const redirect = response.headers.get("location");
  const accessRedirect = !redirect || new URL(redirect, origin).hostname.endsWith(".cloudflareaccess.com");
  const secure = blocked && accessRedirect;
  console.log(`${secure ? "PASS" : "FAIL"} ${path}: HTTP ${response.status}`);
  if (!secure) failed = true;
  await response.body?.cancel();
}
if (failed) process.exit(1);
console.log("Anonymous requests are blocked. This does not replace an owner-login or cross-user isolation test.");
