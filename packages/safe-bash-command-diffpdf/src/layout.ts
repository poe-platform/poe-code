import type { PdfTextLine } from "@poe-code/pdf-ast";

interface PageLayout {
  readonly mediaBox: readonly number[];
  readonly cropBox: readonly number[] | null;
  readonly userUnit: number;
  readonly rotation: number;
  readonly lines: readonly PdfTextLine[];
}

// Compare distances directly: rounding would split nearby values at bucket edges.
const geometryTolerance = 0.001;
function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, index) => Math.abs(value - b[index]!) <= geometryTolerance);
}

export function sameLayout(a: PageLayout, b: PageLayout): boolean {
  if (a.rotation !== b.rotation || a.userUnit !== b.userUnit
    || !sameNumbers(a.mediaBox, b.mediaBox)
    || (a.cropBox === null || b.cropBox === null ? a.cropBox !== b.cropBox : !sameNumbers(a.cropBox, b.cropBox))
    || a.lines.length !== b.lines.length) return false;
  return a.lines.every((line, index) => {
    const other = b.lines[index]!;
    return line.text === other.text && sameNumbers(line.bbox, other.bbox)
      && line.words.length === other.words.length && line.words.every((word, index) => {
        const otherWord = other.words[index]!;
        return word.text === otherWord.text && sameNumbers(word.bbox, otherWord.bbox)
          && word.glyphs.length === otherWord.glyphs.length && word.glyphs.every((glyph, index) => {
            const otherGlyph = otherWord.glyphs[index]!;
            return glyph.unicode === otherGlyph.unicode && glyph.fontName === otherGlyph.fontName
              && !!glyph.vertical === !!otherGlyph.vertical
              && sameNumbers([glyph.fontSize, glyph.baselineY, glyph.advanceWidth],
                [otherGlyph.fontSize, otherGlyph.baselineY, otherGlyph.advanceWidth])
              && sameNumbers(glyph.bbox, otherGlyph.bbox) && sameNumbers(glyph.matrix, otherGlyph.matrix);
          });
      });
  });
}
