import {docxFootnoteParagraph, footnoteHeight, type FootnoteLine} from "./docx-footnotes.js";
import {docxFontHeight, rtfSuperscript} from "./docx-font-height.js";
import {DocxStoryLines, type DocxStoryStyle} from "./docx-stories.js";
import type {DocBlock} from "./html.js";

/** HTML notes use the same bounded wrapping, metrics and page reservation as Word notes. */
function htmlPdfFootnote(blocks: readonly DocBlock[], label: string, width: number, height: number): FootnoteLine[] {
  const lines: FootnoteLine[] = [];
  const font: DocxStoryStyle = {size: 12, fontFamily: "Times-Roman"};
  for (const [index, block] of (blocks.length ? blocks : [{kind: "paragraph", text: ""} as DocBlock]).entries()) {
    if (block.kind !== "paragraph" && block.kind !== "heading") throw new Error("Unsupported HTML footnote content");
    const layout = new DocxStoryLines(width, height - footnoteHeight(lines));
    const text = block.text ?? "";
    if (!index) layout.add(label, font);
    let offset = 0;
    for (const style of block.styles ?? []) {
      if (style.start > offset) layout.add(text.slice(offset, style.start), font);
      layout.add(text.slice(style.start, style.end), {size: style.size ?? 12, fontFamily: style.fontFamily ?? "Times-Roman",
        bold: style.bold, italic: style.italic, color: style.color, highlight: style.highlight,
        underline: style.underline ?? 0, strike: style.strike ?? false, baselineRise: style.baselineRise});
      offset = style.end;
    }
    if (offset < text.length) layout.add(text.slice(offset), font);
    layout.endLine();
    lines.push(...docxFootnoteParagraph(layout.lines, block.lineSpacing, block.spaceBefore ?? 0,
      block.spaceAfter ?? 283 / 20, docxFontHeight(12, false, false, "Times-Roman"), font));
    if (footnoteHeight(lines) > height) throw new Error("HTML footnotes do not fit on the page");
  }
  return lines;
}

export function htmlPdfFootnotes(blocks: DocBlock[], notes: ReadonlyMap<number, {kind: "footnote" | "endnote"; blocks: DocBlock[]}>, width: number, height: number): void {
  let number = 0;
  for (const block of blocks) {
    if (block.cellStyles?.some(row => row.some(cell => cell.some(style => style.noteKind === "footnote"))))
      throw new Error("Unsupported HTML footnote in a table");
    if (!block.styles?.some(style => style.noteKind === "footnote")) continue;
    const source = block.text ?? "";
    let text = "", offset = 0;
    for (const style of block.styles) {
      const start = style.start, end = style.end;
      text += source.slice(offset, start);
      style.start = text.length;
      if (style.noteKind === "footnote") {
        const label = String(++number), body = notes.get(style.noteId!)!;
        const lines = block.footnotes ??= [];
        lines.push(...htmlPdfFootnote(body.blocks, label, width, height - footnoteHeight(lines)));
        Object.assign(style, rtfSuperscript(style.size ?? 12, style.bold, style.italic, style.fontFamily ?? "Times-Roman"));
        text += label;
      } else text += source.slice(start, end);
      style.end = text.length;
      offset = end;
    }
    block.text = text + source.slice(offset);
  }
}
