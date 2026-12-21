export const driveEndpoint = "/api/drive/files";
export const driveLimit = 16 * 1024 * 1024;
export const textLimit = 1024 * 1024;
export const nameLimit = 160;
export const fileId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const desktopTypes = ["odt", "ods", "odp", "docx", "xlsx", "pptx"];
export const documentTypes = [...desktopTypes, "doc", "xls", "ppt", "rtf"];
export const fileGroups = {
  documents: ["docx", "odt", "doc", "rtf"],
  spreadsheets: ["xlsx", "ods", "xls", "csv"],
  presentations: ["pptx", "odp", "ppt"],
  notes: ["md", "txt"],
};
export const fileOrders = ["modified", "name", "size"] as const;
export const textTypes = ["txt", "md", "csv"];
export const extension = (name: string) => name.split(".").at(-1)!.toLowerCase();
export type DriveView = "all" | "starred" | "trash" | "office";
export type DriveFile = {
  id: string; version: number; name: string; size: number; modified: number;
  starred: boolean; trashed: boolean;
};
export type DrivePage = { files: DriveFile[]; hasMore: boolean };
export type FileChange = { name: string } | { starred: boolean } | { trashed: boolean };

export function validName(value: unknown): value is string {
  return typeof value === "string" && !!value && value.length <= nameLimit && value === value.trim() &&
    !/[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(value) && value !== "." && value !== "..";
}
