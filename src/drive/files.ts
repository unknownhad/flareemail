import { api } from "../api";
import { driveEndpoint, driveLimit, extension, documentTypes, textTypes, textLimit, validName, type DriveFile } from "../../shared/drive";

export const hasOfficeEngine = import.meta.env.FLARE_OFFICE_WASM === true;
export const downloadUrl = (file: DriveFile) => `${driveEndpoint}/${file.id}/download?version=${file.version}`;
export const editorUrl = (file: DriveFile) => `/office/edit?id=${file.id}`;
export function editable(file: DriveFile) {
  const ext = extension(file.name);
  return !file.trashed && file.name.includes(".") &&
    (textTypes.includes(ext) ? file.size <= textLimit : hasOfficeEngine && documentTypes.includes(ext));
}

export async function putFile(id: string, name: string, version: number, body: Blob) {
  if (!validName(name)) throw new Error("Choose a valid file name without slashes or surrounding spaces.");
  if (body.size > driveLimit) throw new Error("Files can be up to 16 MiB.");
  const { file } = await api<{ file: DriveFile }>(`${driveEndpoint}/${id}`, {
    method: "PUT", body,
    headers: { "Content-Type": "application/octet-stream", "X-Flare-Name": encodeURIComponent(name), "X-Flare-Version": String(version) },
  });
  return file;
}

export async function readFile(file: DriveFile, signal: AbortSignal) {
  const response = await fetch(downloadUrl(file), {
    headers: { "X-Requested-With": "XMLHttpRequest" },
    credentials: "same-origin", cache: "no-store", redirect: "error", signal,
  });
  if (!response.ok || response.headers.get("Content-Type") !== "application/octet-stream") {
    throw new Error("Could not open this file. Refresh Drive and try again.");
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== file.size) throw new Error("The file did not finish downloading. Try again.");
  return bytes;
}
