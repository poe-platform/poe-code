import type { Resources } from "./resources.js";

// Windows-1252's exceptional 0x80..0x9f mappings, including undefined controls.
const latinHigh = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

export function encodeLatin(text: string, resources: Resources): Uint8Array {
  // Reserve scans (including the fixed 32-character lookup) and storage before
  // allocating. One Unicode code point emits at most one byte, including '?'.
  resources.admit("work", text.length * 34);
  resources.admit("decoded", text.length * 2);
  resources.admit("retained", text.length);
  resources.admit("output", text.length);
  const bytes = new Uint8Array(text.length);
  let length = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    const mapped = latinHigh.indexOf(character);
    bytes[length++] = mapped >= 0 ? mapped + 0x80 : code < 0x80 || (code >= 0xa0 && code <= 0xff) ? code : 0x3f;
  }
  return bytes.subarray(0, length);
}
