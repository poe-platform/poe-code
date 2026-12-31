import types from "./joining-types.json" with { type: "json" };
import type { GlyphPosition } from "./gpos.js";

// Unicode 17 DerivedJoiningType.txt, including transparent combining marks.
export function* joinArabic(characters: readonly string[], glyphs: GlyphPosition[], step: () => boolean): Generator<void> {
  let previous = -1, previousType = "U";
  for (let i = 0; i < characters.length; i++) {
    if (step()) yield;
    const code = characters[i]!.codePointAt(0)!;
    let lower = 0, upper = types.length, type = "U";
    while (lower < upper) {
      const mid = (lower + upper) >>> 1, row = types[mid]!;
      if (code < (row[0] as number)) upper = mid;
      else if (code > (row[1] as number)) lower = mid + 1;
      else { type = row[2] as string; break; }
    }
    if (type === "T") continue;
    const glyph = glyphs[i]!;
    if (type === "D" || type === "R" || type === "L" || type === "C") glyph.form = 0x69736f6c; // isol
    if ((previousType === "D" || previousType === "L" || previousType === "C") && (type === "D" || type === "R" || type === "C")) {
      const before = glyphs[previous]!;
      if (before.form) before.form = before.form === 0x66696e61 ? 0x6d656469 : 0x696e6974; // fina → medi, isol → init
      if (glyph.form) glyph.form = 0x66696e61;
    }
    previous = i; previousType = type;
  }
}
