import {docxEmphasisPath} from "./docx-font-height.js";
import {cosArray, cosDict, cosHexString, cosName, cosNumber, cosStream, dictGet, dictSet, embedTrueTypeFontInCos, serializeContentAst, type PdfContentNode, type PdfPage, type ParsedTrueTypeFont} from "@poe-code/pdf-ast";
import {runBorderLines} from "./docx-run-border.js";
import type {DocxShapedBorder, DocxShapedGlyph} from "./docx-bidi.js";
import type {DocBlock} from "./html.js";

/** Keep each shaped line in a form, as in the retained writer, so extraction
 * follows authored text rather than guessing columns from individual glyphs. */
export function drawDocxBidiLine(page: PdfPage, line: {glyphs: DocxShapedGlyph<NonNullable<DocBlock["styles"]>[number]>[]; borders: DocxShapedBorder[]}, x: number, y: number): void {
  const fonts = new Map<ParsedTrueTypeFont, {name: string; glyphs: Map<number, string>}>();
  const content: PdfContentNode[] = [...docxBidiBorderPaths(line.borders, x, y)];
  for (const glyph of line.glyphs) {
    let font = fonts.get(glyph.font);
    if (!font) { font = {name: `F${fonts.size}`, glyphs: new Map()}; fonts.set(glyph.font, font); }
    font.glyphs.set(glyph.id, glyph.unicode);
    const color = glyph.style?.color, scale = (glyph.style?.horizontalScale ?? 100) / 100;
    const text: PdfContentNode = {kind: "text-object", commands: [
      {kind: "state-op", operator: "rg", operands: (color ? [0, 2, 4].map(i => parseInt(color.slice(i, i + 2), 16) / 255) : [0.15, 0.15, 0.15]).map(value => cosNumber(value))},
      {kind: "font", fontName: font.name, size: glyph.size},
      {kind: "matrix", matrix: [scale, 0, glyph.skew * scale, 1, x + glyph.x, y + glyph.y + (glyph.style?.baselineRise ?? 0)]},
      {kind: "show-text", token: cosHexString(glyph.id.toString(16).padStart(4, "0"))}
    ]};
    content.push(glyph.actualText === undefined ? text : {kind: "marked-content", tag: "Span", actualText: glyph.actualText, children: [text]});
    const style = glyph.style;
    if (style?.emphasis) {
      const segments = docxEmphasisPath(glyph.unicode, style.emphasis, x + glyph.x, y + glyph.y + (style.baselineRise ?? 0), glyph.size, !!style.bold, !!style.italic, style.fontFamily, scale, glyph);
      if (segments.length) content.push({kind: "path-op", segments, paint: "f*"});
    }
  }
  const resources = cosDict({Font: cosDict(Object.fromEntries([...fonts].map(([font, entry]) => [entry.name, embedTrueTypeFontInCos(page.cosDoc, font, entry.glyphs)])))});
  const form = page.cosDoc.allocateObject(cosStream(serializeContentAst(content), {dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, page.width, page.height].map(value => cosNumber(value))), Resources: resources
  })}));
  const pageResources = page.getResourcesDict();
  const objects = page.cosDoc.resolveDict(dictGet(pageResources, "XObject")) ?? cosDict({});
  let name = `Bidi${objects.entries.length}`;
  while (dictGet(objects, name)) name += "_";
  dictSet(objects, name, form); dictSet(pageResources, "XObject", objects);
  page.setContentAst([...page.getContentAst(), {kind: "xobject", name}]);
}

/** Paint the font portion rectangles without joining across RTL portions. */
export function* docxBidiBorderPaths(borders: readonly DocxShapedBorder[], x: number, y: number): Generator<PdfContentNode> {
  for (const box of borders) {
    const {border} = box;
    const children: PdfContentNode[] = [
      {kind: "state-op", operator: "RG", operands: [0, 2, 4].map(i => cosNumber(parseInt(border.color.slice(i, i + 2), 16) / 255))},
      {kind: "state-op", operator: "w", operands: [cosNumber(border.width)]}
    ];
    let edge = 0;
    for (const [x1, y1, x2, y2] of runBorderLines(border, x + box.left, x + box.right, y + box.top, y + box.bottom)) {
      const joined = edge === 1 && box.joinRight || edge === 3 && box.joinLeft;
      edge++;
      if (!joined) children.push({kind: "path-op", segments: [{kind: "move", x: x1, y: y1}, {kind: "line", x: x2, y: y2}], paint: "S"});
    }
    yield {kind: "graphics-group", ops: children};
  }
}
