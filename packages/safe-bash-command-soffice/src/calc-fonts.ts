import { decodeFontBytes } from "./font-bytes.js";
import { fontTables } from "#font-tables";
import type { FontCapability } from "@poe-code/spreadsheet-engine";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";

/** Portable sans, serif and monospaced fallbacks with real bold and italic faces. */
export const calcFonts: FontCapability = {
  async resolve({ family, bold, italic, maxBytes, signal }) {
    signal.throwIfAborted();
    const style = bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular";
    const serif = ["times new roman", "times", "liberation serif", "serif"].includes(family.toLowerCase());
    const mono = ["courier new", "courier", "liberation mono", "monospace"].includes(family.toLowerCase());
    const face = serif ? fontTables.calcSerifFontData[style]
      : mono ? fontTables.calcMonoFontData[style]
      : fontTables.calcFontData[family === "DejaVu Sans" ? "Unicode" : style];
    if (face.size > maxBytes) throw new RangeError("Calc font exceeds the input budget");
    return readZipArchiveEntries(decodeFontBytes(face.zip)).get("font.ttf")!;
  }
};

let characters: Set<string> | undefined;
export function needsUnicodeFont(text: string): boolean {
  characters ??= new Set(fontTables.calcFontCharacters);
  return Array.from(text).some(character => !["\n", "\r", "\t"].includes(character) && !characters!.has(character));
}
