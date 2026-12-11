import fontkit from "@pdf-lib/fontkit";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { calcFontData } from "./calc-font-data.js";
import { calcSerifFontData } from "./calc-serif-font-data.js";
import { calcMonoFontData } from "./calc-mono-font-data.js";
import { docxCaladeaFontData } from "./docx-caladea-font-data.js";
import type { DocxFontFamily } from "./docx-run-font.js";

// Only the bundled faces enter this cache; document text cannot grow it.
const heights = new Map<string, number>();
export function docxFontHeight(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica"): number {
  const style = bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular";
  const key = `${family}:${style}`;
  let height = heights.get(key);
  if (height === undefined) {
    const data = family === "Times-Roman" ? calcSerifFontData : family === "Courier" ? calcMonoFontData : family === "Caladea" ? docxCaladeaFontData : calcFontData;
    const bytes = readZipArchiveEntries(Uint8Array.from(atob(data[style].zip), char => char.charCodeAt(0))).get("font.ttf")!;
    const font = fontkit.create(bytes);
    height = (font.ascent - font.descent + font.lineGap) / font.unitsPerEm;
    heights.set(key, height);
  }
  return size * height;
}
