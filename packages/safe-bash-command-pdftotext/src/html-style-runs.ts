import { htmlTextAnchor, htmlTextBBox, htmlTextTransform } from "@poe-code/pdf-ast";
import type { PdfTextLine, PdfRect, PdfRgbColor, PdfLinkAnnotation, PdfPlacedGlyph } from "@poe-code/pdf-ast";

/** Keep the extractor's word spacing while splitting even within a word. */
export function* htmlTextRuns(line: PdfTextLine, annotations: readonly PdfLinkAnnotation[], positioned: boolean) {
  let run: { htmlTransform: ReturnType<typeof htmlTextTransform>; htmlAnchor: readonly [number, number] | undefined; text: string; bbox: PdfRect; fontName: string; fontSize: number; color: PdfRgbColor; spaceBefore: boolean; uri: string | undefined } | undefined;
  let previous: PdfPlacedGlyph | undefined;
  let firstWord = true;
  for (const word of line.words) {
    let spaceBefore = !firstWord; firstWord = false;
    for (const glyph of word.glyphs) {
      const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
      const uri = annotations.find(({ rect, uri }) => uri
        && x >= Math.min(rect[0], rect[2]) && x < Math.max(rect[0], rect[2])
        && y >= Math.min(rect[1], rect[3]) && y < Math.max(rect[1], rect[3]))?.uri;
      // Source spaces are retained in words; inferred word gaps need their
      // own positions even when smaller than the large-column threshold.
      const columnGap = positioned && previous && (spaceBefore || glyph.bbox[0] - previous.bbox[2]
        > Math.max(previous.type3HtmlFontSize ?? previous.fontSize, glyph.type3HtmlFontSize ?? glyph.fontSize) * 0.7);
      const transform = positioned ? htmlTextTransform(glyph) : undefined;
      if (run && (run.htmlTransform?.join(",") !== transform?.join(",") || columnGap || run.uri !== uri || run.fontName !== glyph.fontName || run.fontSize !== (glyph.type3HtmlFontSize ?? glyph.fontSize)
        || run.color.r !== glyph.color.r || run.color.g !== glyph.color.g || run.color.b !== glyph.color.b)) {
        yield run; run = undefined;
      }
      const bbox = htmlTextBBox(glyph);
      if (!run) run = { htmlTransform: transform, htmlAnchor: htmlTextAnchor({ ...glyph, bbox }), text: glyph.unicode, bbox, fontName: glyph.fontName, fontSize: glyph.type3HtmlFontSize ?? glyph.fontSize, color: glyph.color, spaceBefore, uri };
      else {
        run.text += (spaceBefore ? " " : "") + glyph.unicode;
        run.bbox = [Math.min(run.bbox[0], bbox[0]), Math.min(run.bbox[1], bbox[1]), Math.max(run.bbox[2], bbox[2]), Math.max(run.bbox[3], bbox[3])];
      }
      previous = glyph;
      spaceBefore = false;
    }
  }
  if (run) yield run;
}
