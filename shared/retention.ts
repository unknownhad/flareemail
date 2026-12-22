export const retentionDays = { trash: 90, spam: 30 } as const;
export const retentionMs = { trash: retentionDays.trash * 86400000, spam: retentionDays.spam * 86400000 };

export function expiryNotice(folder: string) {
  if (folder === "trash" || folder === "spam") {
    return `Permanently deleted after ${retentionDays[folder]} days in ${folder === "trash" ? "Trash" : "Spam"}.`;
  }
  return "";
}
