import type { Response } from "express";
import { db, downloadLogTable } from "@workspace/db";
import { accessFrom } from "./access";
import { logger } from "./logger";

/** Records who downloaded or opened which file (append-only table). Never blocks the download. */
export async function logDownload(res: Response, entry: { kind: "email_attachment" | "order_file" | "document"; itemId: string; orderId: string | null; filename: string; mode: string }) {
  const a = accessFrom(res);
  if (!a) return;
  try {
    await db.insert(downloadLogTable).values({ userId: a.userId, userLabel: a.name || a.email || a.userId, ...entry, filename: entry.filename.slice(0, 300) });
  } catch (err) {
    logger.warn({ err: (err as Error).message, ...entry }, "Could not record a download");
  }
}

/**
 * How risky a file from outside is to open on a staff computer.
 * executable: programs and scripts; never served.
 * macro: Office files that can carry macros; served with a warning flag.
 */
export type FileRisk = "none" | "macro" | "executable";
const EXECUTABLE = /\.(exe|msi|msp|bat|cmd|com|scr|pif|cpl|dll|vbs|vbe|js|jse|wsf|wsh|ps1|psm1|psd1|hta|jar|lnk|reg|iso|img|vhd|vhdx|apk|appx|msix|dmg|pkg|sh|run|chm)$/i;
const MACRO = /\.(xlsm|xltm|xlam|xlsb|docm|dotm|pptm|potm|ppsm|ppam|sldm)$/i;
export function fileRisk(filename: string, contentType = ""): FileRisk {
  const name = filename.trim().toLowerCase();
  if (EXECUTABLE.test(name) || /x-msdownload|x-msdos-program|x-sh\b|java-archive|x-ms-installer/i.test(contentType)) return "executable";
  if (MACRO.test(name) || /macroenabled/i.test(contentType)) return "macro";
  return "none";
}
