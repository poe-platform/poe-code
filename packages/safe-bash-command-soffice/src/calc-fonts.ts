import type { FontCapability } from "@poe-code/spreadsheet-engine";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { calcFontData } from "./calc-font-data.js";

/** A portable proportional fallback with real bold and italic faces. */
export const calcFonts: FontCapability = {
  async resolve({ bold, italic, maxBytes, signal }) {
    signal.throwIfAborted();
    const face = calcFontData[bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular"];
    if (face.size > maxBytes) throw new RangeError("Calc font exceeds the input budget");
    return readZipArchiveEntries(Uint8Array.from(atob(face.zip), character => character.charCodeAt(0))).get("font.ttf")!;
  }
};
