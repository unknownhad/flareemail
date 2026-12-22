import type { Page } from "@playwright/test";

// WebKit sends Blobs over HTTP, but its Playwright network inspector omits
// them from postDataBuffer(), even inside a FormData attachment. Let WebKit
// serialize these bodies, then pass the bytes to fetch as an ArrayBuffer.
// Leave the large-file multipart upload path untouched.
export async function captureUploads(page: Page) {
  if (page.context().browser()?.browserType().name() !== "webkit") return;
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (init?.method === "PUT" && init.body instanceof Blob &&
          typeof url === "string" && /^\/api\/drive\/files\/[^/]+$/.test(url)) {
        return original(url, { ...init, body: await init.body.arrayBuffer() });
      }
      if (url === "/api/send" && init?.body instanceof FormData && init.body.has("attachment")) {
        const upload = new Request(url, init);
        return original(url, { ...init, headers: upload.headers, body: await upload.arrayBuffer() });
      }
      return original(url, init);
    };
  });
}
