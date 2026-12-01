import type { FontCapability } from "@poe-code/spreadsheet-engine";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { calcFontData, calcFontCharacters } from "./calc-font-data.js";

/** Portable sans, serif and monospaced fallbacks with real bold and italic faces. */
export const calcFonts: FontCapability = {
  async resolve({ family, bold, italic, maxBytes, signal }) {
    signal.throwIfAborted();
    const style = bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular";
    const serif = ["times new roman", "times", "liberation serif", "serif"].includes(family.toLowerCase());
    const mono = ["courier new", "courier", "liberation mono", "monospace"].includes(family.toLowerCase());
    const face = serif ? (await import("./calc-serif-font-data.js")).calcSerifFontData[style]
      : mono ? (await import("./calc-mono-font-data.js")).calcMonoFontData[style]
      : calcFontData[family === "DejaVu Sans" ? "Unicode" : style];
    if (face.size > maxBytes) throw new RangeError("Calc font exceeds the input budget");
    return readZipArchiveEntries(Uint8Array.from(atob(face.zip), character => character.charCodeAt(0))).get("font.ttf")!;
  }
};

const characters = new Set(calcFontCharacters);
export function needsUnicodeFont(text: string): boolean {
  return Array.from(text).some(character => !["\n", "\r", "\t"].includes(character) && !characters.has(character));
}
