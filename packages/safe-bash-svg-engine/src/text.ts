import type { XmlElement } from "@poe-code/xml-ast";
import type { PdfDocument } from "@poe-code/pdf-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { length } from "./length.js";
import { attributes, inheritedStyle, validateStyle } from "./style.js";

type Style = Record<string, string>;
interface Glyph {
  text: string; x: number; y: number; rotation: number; scale: number;
  size: number; font: ReturnType<PdfDocument["embedStandardFont"]>; style: Style;
  advance: number; chunk: boolean;
}

export async function layoutSvgText(root: XmlElement, rootStyle: Style, style: (node: XmlElement, inherited: Style) => Style, doc: PdfDocument, signal: AbortSignal): Promise<Glyph[]> {
  const glyphs: Glyph[] = [];
  let x = 0, y = 0;
  const frames: { lists: Record<string, number[]>; index: number }[] = [];
  const position = (name: string): number | undefined => {
    for (let i = frames.length - 1; i >= 0; i--) {
      const frame = frames[i]!, list = frame.lists[name];
      if (list?.length) {
        const value = list[name === "rotate" ? Math.min(frame.index, list.length - 1) : frame.index];
        if (value !== undefined) return value;
      }
    }
    return undefined;
  };
  const visit = async (node: XmlElement, a: Style) => {
    await yieldTurn(signal);
    if (a.display === "none") return;
    validateStyle(a);
    if (!["text", "tspan", "a"].includes(node.localName)) throw new SyntaxError(`Unsupported SVG text element ${node.localName}`);
    const own = attributes(node);
    const lists: Record<string, number[]> = {};
    for (const key of ["x", "y", "dx", "dy", "rotate"]) if (own[key]) lists[key] = own[key]!.trim().split(/[\s,]+/u).map(value => length(value, 0));
    frames.push({ lists, index: 0 });
    const start = glyphs.length;
    const parentSize = length(a["font-size"], 16);
    if (parentSize < 0) throw new SyntaxError("Negative SVG font size");
    const bold = a["font-weight"] === "bold" || a["font-weight"] === "bolder" || Number(a["font-weight"]) >= 600;
    const italic = a["font-style"] === "italic" || a["font-style"] === "oblique";
    let family = "Helvetica";
    for (const candidate of (a["font-family"] ?? "sans-serif").split(",")) {
      const name = candidate.trim().replaceAll('"', "").replaceAll("'", "").toLowerCase();
      if (["serif", "times", "times new roman", "times-roman"].includes(name)) { family = "Times"; break; }
      if (["monospace", "courier", "courier new"].includes(name)) { family = "Courier"; break; }
      if (["sans-serif", "arial", "helvetica"].includes(name)) break;
    }
    const font = doc.embedStandardFont(family === "Times"
      ? bold ? italic ? "Times-BoldItalic" : "Times-Bold" : italic ? "Times-Italic" : "Times-Roman"
      : family === "Courier" ? bold ? italic ? "Courier-BoldOblique" : "Courier-Bold" : italic ? "Courier-Oblique" : "Courier"
      : bold ? italic ? "Helvetica-BoldOblique" : "Helvetica-Bold" : italic ? "Helvetica-Oblique" : "Helvetica");
    for (const content of node.content) {
      if (content.kind === "element") { await visit(content, style(content, inheritedStyle(a))); continue; }
      if (content.kind !== "text" && content.kind !== "cdata") continue;
      const text = a.space === "preserve" ? content.text.replaceAll("\n", " ").replaceAll("\r", " ").replaceAll("\t", " ") : content.text.replaceAll("\n", "").replaceAll("\r", "").replaceAll("\t", " ");
      for (const char of text) {
        if (a.space !== "preserve" && char === " " && (!glyphs.length || glyphs.at(-1)!.text === " ")) continue;
        if (glyphs.length % 256 === 0) await yieldTurn(signal);
        const px = position("x"), py = position("y");
        if (px !== undefined) x = px;
        if (py !== undefined) y = py;
        x += position("dx") ?? 0; y += position("dy") ?? 0;
        const spacing = (a["letter-spacing"] === "normal" ? 0 : length(a["letter-spacing"], 0)) + (char === " " && a["word-spacing"] !== "normal" ? length(a["word-spacing"], 0) : 0);
        const advance = font.widthOfTextAtSize(char, parentSize) + spacing;
        const baseline = a["dominant-baseline"];
        let offset = baseline === "middle" ? parentSize * 0.25 : baseline === "central" ? parentSize * 0.35 : baseline === "hanging" || baseline === "text-before-edge" ? parentSize * 0.8 : baseline === "text-after-edge" ? -parentSize * 0.2 : 0;
        const shift = a["baseline-shift"];
        if (shift === "super") offset -= parentSize * 0.6;
        else if (shift === "sub") offset += parentSize * 0.3;
        else if (shift && shift !== "baseline") offset -= shift.endsWith("%") ? Number(shift.slice(0, -1)) * parentSize / 100 : length(shift, 0);
        glyphs.push({ text: char, x, y: y + offset, size: parentSize, font, style: a, advance, rotation: position("rotate") ?? 0, scale: 1, chunk: !glyphs.length || px !== undefined || py !== undefined });
        x += advance;
        for (const frame of frames) frame.index++;
      }
    }
    frames.pop();
    if (own.textLength && glyphs.length > start) {
      const first = glyphs[start]!, last = glyphs.at(-1)!;
      const width = last.x + last.advance - first.x;
      const desired = length(own.textLength, width);
      if (desired < 0) throw new SyntaxError("Negative SVG textLength");
      if (width > 0) {
        const scale = desired / width, count = glyphs.length - start;
        for (let i = start; i < glyphs.length; i++) {
          const glyph = glyphs[i]!;
          if (own.lengthAdjust === "spacingAndGlyphs") {
            glyph.x = first.x + (glyph.x - first.x) * scale; glyph.scale *= scale; glyph.advance *= scale;
          } else if (!own.lengthAdjust || own.lengthAdjust === "spacing") {
            if (count > 1) glyph.x += (desired - width) * (i - start) / (count - 1);
          } else throw new SyntaxError("Invalid SVG lengthAdjust");
        }
        x += desired - width;
      }
    }
  };
  await visit(root, rootStyle);
  while (glyphs.at(-1)?.text === " " && glyphs.at(-1)!.style.space !== "preserve") glyphs.pop();
  for (let start = 0; start < glyphs.length;) {
    let end = start + 1;
    while (end < glyphs.length && !glyphs[end]!.chunk) end++;
    const first = glyphs[start]!, last = glyphs[end - 1]!;
    const width = last.x + last.advance - first.x;
    const offset = first.style["text-anchor"] === "middle" ? width / 2 : first.style["text-anchor"] === "end" ? width : 0;
    for (let i = start; i < end; i++) glyphs[i]!.x -= offset;
    start = end;
  }
  return glyphs;
}
