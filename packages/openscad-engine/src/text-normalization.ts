import classes from "./combining-classes.json" with { type: "json" };
import type { OpenTypeFont } from "./opentype.js";

const hebrewMarkOrder = [22, 15, 16, 17, 23, 18, 19, 20, 21, 14, 24, 12, 25, 13, 10, 11];

// Canonical combining classes from Unicode 17 UnicodeData.txt.
function combiningClass(character: string): number {
  const code = character.codePointAt(0)!;
  let lower = 0, upper = classes.length;
  while (lower < upper) {
    const mid = (lower + upper) >>> 1, range = classes[mid]!;
    if (code < range[0]!) upper = mid;
    else if (code > range[1]!) lower = mid + 1;
    else {
      const order = range[2]!;
      // Hebrew typography orders shin/sin dots, dagesh and rafe before
      // vowels so composition and mark anchors see their adjacent bases.
      return hebrewMarkOrder[order - 10] ?? order;
    }
  }
  return 0;
}

/** Canonical composition must retain glyphs the selected font can draw. */
export function* normalizeText(text: string, font: OpenTypeFont, step: () => boolean, allocate: (count: number) => void): Generator<void, string[]> {
  const decomposed: { character: string; order: number }[] = [];
  allocate(text.length);
  const characters = [...text];
  for (let i = 0; i < characters.length; i++) {
    const character = characters[i]!;
    if (step()) yield;
    let parts = [...character.normalize("NFD")];
    allocate(parts.length);
    // Decomposition must not replace a missing letter with partial ink.
    // A lone supported character keeps its original glyph.
    const followedByMark = i + 1 < characters.length && combiningClass(characters[i + 1]!) !== 0;
    const supported = font.glyphId(character.codePointAt(0)!);
    if (supported && !followedByMark) parts = [character];
    else if (parts.some(part => !font.glyphId(part.codePointAt(0)!))) {
      // Retain supported intermediate compositions, such as Å → Å or Ǻ → Å + acute.
      const decomposedParts = parts;
      parts = [character];
      if (!supported) for (let length = decomposedParts.length; length > 0; length--) {
        if (step()) yield;
        const composed = [...decomposedParts.slice(0, length).join("").normalize("NFC")];
        if (composed.length === 1 && font.glyphId(composed[0]!.codePointAt(0)!)
          && decomposedParts.slice(length).every(part => font.glyphId(part.codePointAt(0)!))) {
          parts = [...composed, ...decomposedParts.slice(length)];
          break;
        }
      }
    }
    for (const part of parts) {
      if (step()) yield;
      const order = combiningClass(part);
      let index = decomposed.length;
      decomposed.push({ character: part, order });
      while (order && index && decomposed[index - 1]!.order > order) {
        if (step()) yield;
        decomposed[index] = decomposed[index - 1]!;
        index--;
      }
      decomposed[index] = { character: part, order };
    }
  }
  const result: string[] = [];
  allocate(decomposed.length);
  let starter = -1, previousOrder = 0;
  for (const { character, order } of decomposed) {
    if (step()) yield;
    if (starter >= 0 && (previousOrder === 0 || previousOrder < order)) {
      const composed = (result[starter]! + character).normalize("NFC");
      if ([...composed].length === 1 && font.glyphId(composed.codePointAt(0)!)) {
        result[starter] = composed;
        continue;
      }
    }
    if (order === 0) starter = result.length;
    result.push(character);
    previousOrder = order;
  }
  // Arabic vowel marks follow shadda in typographic order, even though
  // their canonical combining classes place them before it.
  for (let i = 1; i < result.length; i++) {
    if (step()) yield;
    if (result[i] !== "\u0651") continue;
    let j = i;
    while (j) {
      if (step()) yield;
      const order = combiningClass(result[j - 1]!);
      if (order < 27 || order > 32) break;
      result[j] = result[j - 1]!;
      j--;
    }
    result[j] = "\u0651";
  }
  return result;
}
