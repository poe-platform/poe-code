import {escapeHtmlText} from "./html-escape.js";

export interface RtfRevision<Author = string> {
  kind: "insertion" | "deletion";
  id: number;
  author: Author;
  date: string;
}

export function rtfRevisionDate(packed: number): string {
  const minute = packed & 63, hour = packed >>> 6 & 31, day = packed >>> 11 & 31;
  const month = packed >>> 16 & 15, year = (packed >>> 20 & 511) + 1900;
  return minute < 60 && hour < 24 && day > 0 && day <= 31 && month > 0 && month <= 12
    ? new Date(Date.UTC(year, month - 1, day, hour, minute)).toISOString().replace(".000Z", "Z") : "";
}

export function rtfRevisionAttributes(trackedChange: RtfRevision): string {
  return ` w:id="${trackedChange.id}" w:author="${escapeHtmlText(trackedChange.author).replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;")}"${trackedChange.date ? ` w:date="${trackedChange.date}"` : ""}`;
}
