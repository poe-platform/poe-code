import type { PdfTextLine, PdfRect, PdfRgbColor } from "@poe-code/pdf-ast";

/** Keep the extractor's word spacing while splitting even within a word. */
export function* htmlTextRuns(line: PdfTextLine) {
  let run: { text: string; bbox: PdfRect; fontName: string; fontSize: number; color: PdfRgbColor; spaceBefore: boolean } | undefined;
  let firstWord = true;
  for (const word of line.words) {
    let spaceBefore = !firstWord; firstWord = false;
    for (const glyph of word.glyphs) {
      if (run && (run.fontName !== glyph.fontName || run.fontSize !== glyph.fontSize
        || run.color.r !== glyph.color.r || run.color.g !== glyph.color.g || run.color.b !== glyph.color.b)) {
        yield run; run = undefined;
      }
      if (!run) run = { text: glyph.unicode, bbox: glyph.bbox, fontName: glyph.fontName, fontSize: glyph.fontSize, color: glyph.color, spaceBefore };
      else {
        run.text += (spaceBefore ? " " : "") + glyph.unicode;
        run.bbox = [Math.min(run.bbox[0], glyph.bbox[0]), Math.min(run.bbox[1], glyph.bbox[1]), Math.max(run.bbox[2], glyph.bbox[2]), Math.max(run.bbox[3], glyph.bbox[3])];
      }
      spaceBefore = false;
    }
  }
  if (run) yield run;
}
