import { driveLimit, driveLimitLabel, drivePartSize, fileId, singleUploadLimit, validName } from "../../shared/drive";
import { hash } from "../crypto";
import { downloadHeaders, HttpError, json, readJson, readLimited } from "../security";

type StoredFile = { name: string; version: number; key: string; size: number };

// R2 reports missing uploads and invalid part lists as binding errors. These
// cannot be fixed by retrying an individual request with the same upload ID.
async function multipartOperation<T>(operation: Promise<T>) {
  try { return await operation; }
  catch (err) {
    if (err instanceof Error && /\b1002[45]\b/.test(err.message)) {
      throw new HttpError(409, "This upload expired or is incomplete. Please select the file again.");
    }
    throw err;
  }
}

// Browser Blob requests have a known length and can go straight to R2.
// Bound the fallback for chunked requests to a single part or small file.
async function contents(request: Request, limit: number, exact: boolean) {
  if (request.headers.get("Content-Type") !== "application/octet-stream" || request.headers.has("Content-Encoding")) {
    throw new HttpError(415, "Expected unencoded file bytes.");
  }
  const message = exact ? "Incorrect upload part size." : "Use multipart upload for large files.";
  const length = request.headers.get("Content-Length");
  if (length !== null && request.body) {
    const size = Number(length);
    if (size > limit) throw new HttpError(413, message);
    if (!Number.isSafeInteger(size) || size < 0 || (exact && size !== limit)) throw new HttpError(400, message);
    return request.body;
  }
  const bytes = await readLimited(request.body, limit, message);
  if (exact && bytes.byteLength !== limit) throw new HttpError(400, message);
  return bytes;
}

export async function upload(request: Request, bucket: R2Bucket, owner: string, id: string,
  action: string | undefined, part: string | null): Promise<Response | StoredFile> {
  const { method, headers } = request;
  const version = Number(headers.get("X-Flare-Version") ?? -1);
  let name: string;
  try { name = decodeURIComponent(headers.get("X-Flare-Name") || ""); }
  catch { throw new HttpError(400, "Invalid file name."); }
  if (!validName(name) || version < 0 || !Number.isSafeInteger(version)) throw new HttpError(400, "Invalid file name or version.");
  if (!action) {
    const key = `drive/${id}/${crypto.randomUUID()}`;
    const object = await bucket.put(key, await contents(request, singleUploadLimit, false));
    if (!object) throw new HttpError(503, "Could not save this file. Try again.");
    if (object.size > singleUploadLimit) {
      await bucket.delete(key);
      throw new HttpError(413, "Use multipart upload for large files.");
    }
    return { name, version, key, size: object.size };
  }

  const size = Number(headers.get("X-Flare-Size"));
  if (size > driveLimit) throw new HttpError(413, `Files can be up to ${driveLimitLabel}.`);
  if (!Number.isSafeInteger(size) || size <= singleUploadLimit) throw new HttpError(400, "Invalid multipart file size.");
  const start = action === "upload" && method === "POST";
  const nonce = start ? crypto.randomUUID() : headers.get("X-Flare-Nonce");
  if (!nonce || !fileId.test(nonce)) throw new HttpError(400, "Invalid upload reference.");
  // R2 binds an upload ID to one key. Changing the owner, file or upload
  // details yields a different key. Never accept a bucket key from the client.
  const key = `drive/${id}/${await hash(JSON.stringify([owner, nonce, name, version, size]))}`;
  if (start) {
    const { uploadId } = await bucket.createMultipartUpload(key);
    return json({ nonce, uploadId }, 201);
  }
  const uploadId = headers.get("X-Flare-Upload");
  if (!uploadId || !/^[!-~]{1,2048}$/.test(uploadId)) throw new HttpError(400, "Invalid upload ID.");
  const current = bucket.resumeMultipartUpload(key, uploadId);
  if (method === "DELETE") {
    await multipartOperation(current.abort());
    return json({ ok: true });
  }

  const count = Math.ceil(size / drivePartSize);
  if (method === "PUT") {
    const number = Number(part);
    if (!Number.isInteger(number) || number < 1 || number > count) throw new HttpError(400, "Invalid upload part.");
    const length = Math.min(drivePartSize, size - (number - 1) * drivePartSize);
    const uploaded = await multipartOperation(current.uploadPart(number, await contents(request, length, true)));
    return json({ etag: uploaded.etag });
  }

  const etags = await readJson<unknown>(request, 512 * 1024);
  if (!Array.isArray(etags) || etags.length !== count ||
      etags.some((etag) => typeof etag !== "string" || !/^[!-~]{1,256}$/.test(etag))) {
    throw new HttpError(400, "Incomplete upload. Check the file and try again.");
  }
  const object = await multipartOperation(current.complete(etags.map((etag, index) => ({ partNumber: index + 1, etag }))));
  if (object.size !== size || object.key !== key) {
    if (object.key === key) await bucket.delete(key);
    throw new HttpError(502, "The uploaded file did not match the expected size. Please try again.");
  }
  return { name, version, key, size };
}

// Single byte ranges let browsers resume a download without buffering the file.
function byteRange(value: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || !size || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start > end) return;
  return { offset: start, length: end - start + 1 };
}

export async function download(request: Request, bucket: R2Bucket, key: string, name: string, size: number) {
  const etag = `"${await hash(key)}"`;
  const headers = new Headers(downloadHeaders(name));
  headers.set("Accept-Ranges", "bytes");
  headers.set("ETag", etag);
  const range = request.headers.get("Range");
  const validator = request.headers.get("If-Range");
  let slice: ReturnType<typeof byteRange>;
  if (range && (!validator || validator === etag)) {
    slice = byteRange(range, size);
    if (!slice) {
      headers.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Range", `bytes ${slice.offset}-${slice.offset + slice.length - 1}/${size}`);
  }
  const object = await bucket.get(key, slice ? { range: slice } : undefined);
  if (!object || object.size !== size) throw new HttpError(503, "File contents unavailable. Try again later.");
  headers.set("Content-Length", String(slice?.length ?? size));
  return new Response(object.body, { headers, status: slice ? 206 : 200 });
}
