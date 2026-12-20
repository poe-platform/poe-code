import { PdfError } from "../errors.js";
import type { ResolvedPageFont } from "../fonts/resolve.js";
import { decodeWinAnsiByte } from "../fonts/standard14.js";
import type { FormAppearanceFont } from "./form-appearance-font.js";

/** Invert the existing font mapping, retaining its source codes and CID widths.
 * ToUnicode labels never become glyph IDs or replacement font resources. */
export function formResolvedFont(resolved: ResolvedPageFont | undefined, admit: (bytes: number) => void): FormAppearanceFont {
  if (!resolved || resolved.verticalMetrics) throw new PdfError("E_CAPABILITY", "Cannot encode form text with this font mapping");
  const font = resolved;
  const codes = new Map<string, number>();
  function add(code: number, character: string) {
    if (!character || codes.has(character) || !Number.isInteger(code) || code < 0 || code > (font.isTwoByteCid ? 0xffffffff : 255)) return;
    admit(80 + character.length * 2); codes.set(character, code);
  }
  if (font.cmap) for (const [code, character] of font.cmap.map) add(code, character);
  if (!font.isTwoByteCid) {
    for (const [code, character] of font.differences) add(code, character);
    // Nonsymbolic TrueType fonts without Encoding use their Unicode cmap.
    const program = font.embeddedTrueType;
    if (program && !program.isSymbolicCmap && !program.isMacRomanCmap) for (let code = 32; code < 256; code++) {
      const character = decodeWinAnsiByte(code);
      if (program.getGlyphId(character.codePointAt(0)!) > 0) add(code, character);
    }
  }
  function codeFor(character: string): number {
    const code = codes.get(character);
    if (code !== undefined) return code;
    if (font.isUnicodeEncoding || font.hasIdentityToUnicode) {
      const code = character.length === 1 ? character.charCodeAt(0) : character.charCodeAt(0) * 65536 + character.charCodeAt(1);
      if (font.hasIdentityToUnicode ? code <= 65535 : typeof font.encodingCMap?.lookup(code) === "number") return code;
    }
    throw new PdfError("E_CAPABILITY", `Form font cannot encode ${JSON.stringify(character)}`);
  }
  function encodeCharacter(character: string): number | Uint8Array {
    const code = codeFor(character);
    if (!font.isTwoByteCid) return code;
    let length = code > 65535 ? 4 : 2;
    if (font.encodingCMap) {
      length = 0;
      for (let i = 0; i < 4 && !length; i++) {
        const ranges = font.encodingCMap.codespaceRanges[i]!;
        for (let j = 0; j < ranges.length; j += 2) if (code >= ranges[j]! && code <= ranges[j + 1]!) { length = i + 1; break; }
      }
      if (!length || typeof font.encodingCMap.lookup(code) !== "number") throw new PdfError("E_CAPABILITY", "Form character has no encoding CMap entry");
    } else if (code > 65535) throw new PdfError("E_CAPABILITY", "Form character exceeds the Identity encoding codespace");
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) bytes[length - i - 1] = Math.floor(code / 2 ** (i * 8)) & 255;
    return bytes;
  }
  return { encodeCharacter, characterWidth(character) {
    const code = codeFor(character), mapped = font.encodingCMap?.lookup(code);
    const cid = typeof mapped === "number" ? mapped : code;
    const width = font.widths.get(cid);
    if (typeof width !== "number" && width !== undefined) throw new TypeError("Form widths require resident font metrics");
    return (width ?? font.defaultWidth) / 1000;
  }, ascent: font.ascent, descent: font.descent,
    bboxTop: font.bboxTop ?? font.ascent, bboxBottom: font.bboxBottom ?? font.descent };
}
