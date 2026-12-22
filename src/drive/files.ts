import { api, ApiError } from "../api";
import {
  driveEndpoint, driveLimit, driveLimitLabel, drivePartSize, singleUploadLimit, officeLimit,
  extension, documentTypes, textTypes, textLimit, validName, type DriveFile,
} from "../../shared/drive";

export const hasOfficeEngine = import.meta.env.FLARE_OFFICE_WASM === true;
export const downloadUrl = (file: DriveFile) => `${driveEndpoint}/${file.id}/download?version=${file.version}`;
export const editorUrl = (file: DriveFile) => `/office/edit?id=${file.id}`;
export function editable(file: DriveFile) {
  const ext = extension(file.name);
  return !file.trashed && file.name.includes(".") &&
    (textTypes.includes(ext) ? file.size <= textLimit : documentTypes.includes(ext) && file.size <= officeLimit);
}

type UploadOptions = { signal?: AbortSignal; onProgress?(uploaded: number): void };
type UploadResponse = { file?: DriveFile } | null;
const unconfirmed = "Couldn't confirm the upload. Check Drive in another tab before trying again.";

async function sendPart(url: string, headers: Record<string, string>, body: Blob, signal: AbortSignal) {
  // Replacing the same numbered part is safe after a lost response.
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const { etag } = await api<{ etag: string }>(url, {
        method: "PUT", headers: { ...headers, "Content-Type": "application/octet-stream" },
        body, signal: AbortSignal.any([signal, AbortSignal.timeout(300000)]),
      });
      return etag;
    } catch (err) {
      if (attempt >= 2 || signal.aborted || !(err instanceof ApiError) ||
          (err.status !== 0 && err.status !== 408 && err.status !== 429 && err.status < 500)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
    }
  }
}

async function multipart(path: string, metadata: Record<string, string>, body: Blob, options: UploadOptions) {
  const start = { ...metadata, "X-Flare-Size": String(body.size) };
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const { nonce, uploadId } = await api<{ nonce: string; uploadId: string }>(`${path}/upload`, {
    method: "POST", headers: start, signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  const headers = { ...start, "X-Flare-Nonce": nonce, "X-Flare-Upload": uploadId };
  const etags = new Array<string>(Math.ceil(body.size / drivePartSize));
  let next = 0, uploaded = 0;
  async function send() {
    while (next < etags.length) {
      const index = next++;
      const chunk = body.slice(index * drivePartSize, (index + 1) * drivePartSize);
      etags[index] = await sendPart(`${path}/upload?part=${index + 1}`, headers, chunk, signal);
      signal.throwIfAborted();
      uploaded += chunk.size;
      options.onProgress?.(uploaded);
    }
  }
  try {
    // Keep at most two slices in flight. The array preserves R2's part order.
    await Promise.all([send(), send()]);
    signal.throwIfAborted();
    return await api<UploadResponse>(`${path}/complete`, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(etags), signal: AbortSignal.timeout(120000),
    });
  } catch (err) {
    controller.abort();
    // The original signal may be cancelled. R2 also expires abandoned uploads.
    void api(`${path}/upload`, { method: "DELETE", headers, keepalive: true, signal: AbortSignal.timeout(10000) })
      .catch(() => {});
    if (uploaded === body.size && err instanceof ApiError && (!err.status || err.status >= 500)) {
      throw new Error(unconfirmed);
    }
    throw err;
  }
}

export async function putFile(id: string, name: string, version: number, body: Blob, options: UploadOptions = {}) {
  if (!validName(name)) throw new Error("Choose a valid file name without slashes or surrounding spaces.");
  if (body.size > driveLimit) throw new Error(`Files can be up to ${driveLimitLabel}.`);
  const path = `${driveEndpoint}/${id}`;
  const headers = { "X-Flare-Name": encodeURIComponent(name), "X-Flare-Version": String(version) };
  const result = body.size > singleUploadLimit
    ? await multipart(path, headers, body, options)
    : await api<UploadResponse>(path, {
      method: "PUT", body, signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000),
      headers: { ...headers, "Content-Type": "application/octet-stream" },
    });
  // Only advance Office's current revision or Drive's upload queue after
  // the server confirms this exact write, even on a successful HTTP status.
  const file = result?.file;
  if (!file || file.id !== id || file.name !== name || file.size !== body.size || file.version !== version + 1 ||
      file.trashed !== false || typeof file.starred !== "boolean" || !Number.isSafeInteger(file.modified)) {
    throw new Error(unconfirmed);
  }
  return file;
}

export async function readFile(file: DriveFile, signal: AbortSignal) {
  if (file.size > officeLimit) throw new Error("This file is too large to open in the browser. Download it from Drive.");
  const response = await fetch(downloadUrl(file), {
    headers: { "X-Requested-With": "XMLHttpRequest" },
    credentials: "same-origin", cache: "no-store", redirect: "error", signal,
  });
  if (response.status === 409) throw new Error("The file changed while opening. Try again to get the latest version.");
  if (!response.ok || !response.headers.get("Content-Type")?.startsWith("application/octet-stream")) {
    throw new Error("Could not download this file. Check your connection and sign-in, then try again.");
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== file.size) throw new Error("The file did not finish downloading. Try again.");
  return bytes;
}

export async function attachmentCopy(file: DriveFile, remaining: number, signal = AbortSignal.timeout(30000)) {
  if (file.size > remaining) throw new Error("This file would exceed the 10 MiB total attachment limit.");
  const bytes = await readFile(file, signal);
  return new File([bytes], file.name, { type: "application/octet-stream" });
}
