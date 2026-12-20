import type { XmlElement } from "@poe-code/safe-fs/xml";
import { docxPortionTracking } from "./docx-run-size.js";
import { cosArray, cosNumber, type PdfPage, type PdfRgbColor, type PdfPathSegment, type ParsedTrueTypeFont } from "@poe-code/pdf-ast";
import { docxSingleUnderline, docxWaveUnderline } from "./docx-font-height.js";
import type { DocxFontFamily } from "./docx-run-font.js";
import { docxEmbeddedFont, docxFitWidth, docxPdfFont } from "./docx-pdf-font.js";
import { docxRunColor } from "./docx-color.js";

/** Keep an explicit auto/theme paint as a reset; a kind-only override inherits paint. */
export function docxUnderlinePaint(node: XmlElement | undefined): XmlElement | undefined {
  return node?.attributes.some(entry => ["color", "themeColor", "themeTint", "themeShade"].includes(entry.localName)) ? node : undefined;
}

export function inheritDocxUnderline(node: XmlElement | undefined, base: XmlElement | undefined): XmlElement | undefined {
  if (!node) return base;
  if (!base) return node;
  return {...node, attributes: [...node.attributes, ...base.attributes.filter(entry =>
    entry.localName === "val" ? !node.attributes.some(attribute => attribute.localName === "val") :
      !docxUnderlinePaint(node) && ["color", "themeColor", "themeTint", "themeShade"].includes(entry.localName))]};
}

/** Bit 30 marks unspecified paint; bit 31 retains word mode; bit 32 retains explicit none; bit 33 marks unspecified kind. */
export function inheritRetainedDocxUnderline(node: bigint | undefined, base: bigint): bigint {
  if (node === undefined) return base;
  const kind = node & (1n << 33n) ? base : node;
  const paint = node & (1n << 30n) ? base : node;
  return (kind & ((31n << 25n) | (1n << 32n) | (1n << 33n))) |
    (paint & ((1n << 30n) | ((1n << 25n) - 1n))) | ((node | base) & (1n << 31n));
}

/** The underline kind and its optional paint are independent run properties. */
export function docxRunUnderline(value: string | undefined): number {
  if (value === undefined || value === "none" || value === "off" || value === "false" || value === "0") return 0;
  if (value === "thick") return 10;
  if (value === "words") return 3;
  if (value === "wave") return 4;
  if (value === "wavyDouble") return 17;
  if (value === "wavyHeavy") return 16;
  if (value === "dotted") return 5;
  if (value === "dottedHeavy") return 12;
  if (value === "dash") return 6;
  if (value === "dashedHeavy") return 11;
  if (value === "dashLong") return 13;
  if (value === "dashLongHeavy") return 9;
  if (value === "dotDash") return 7;
  if (value === "dashDotHeavy") return 15;
  if (value === "dotDotDash") return 8;
  if (value === "dashDotDotHeavy") return 14;
  if (value !== "single" && value !== "double")
    throw new Error("Unsupported DOCX run underline: expected single, double, words, wave, wavyDouble, wavyHeavy, dotted, dottedHeavy, dash, dashedHeavy, dotDash, dashDotHeavy, dotDotDash, dashDotDotHeavy, dashLong, dashLongHeavy, thick or none");
  return value === "double" ? 2 : 1;
}

export function docxRunUnderlineColor(value: string | undefined, themed: boolean, pdf: boolean): string | undefined {
  // Writer PDF keeps explicit COL_AUTO underline paint (all-FF channels).
  if (value === "auto") return pdf ? "FFFFFF" : undefined;
  if (value === undefined && !themed) return undefined;
  try { return docxRunColor(value, themed); }
  catch { throw new Error("Unsupported DOCX run underline color: expected six-digit RGB or auto"); }
}

/** Automatic script word lines use the reduced layout face, including standard-font substitutes. */
export function docxScriptUnderlineWidth(text: string, size: number, bold: boolean, italic: boolean, family?: DocxFontFamily): number {
  let width = 0;
  for (const character of text) {
    if (docxPdfFont(character, bold, italic, family) === "standard") {
      const font = docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", family === "Times-Roman" ? "Times New Roman" : family);
      width += font.getAdvanceWidthUnits(font.getGlyphId(character.codePointAt(0)!)) * size / font.unitsPerEm;
    } else width += docxFitWidth(character, size, bold, italic, family);
  }
  return width;
}

/** Paint word-only underlines without splitting the shaped text or its layout runs. */
export function* wordUnderlineRanges(text: string, measure: (text: string) => number): Generator<[number, number]> {
  let left: number | undefined, x = 0, previous = "", previousWidth = 0;
  for (const character of text) {
    if (!character.trim()) {
      if (left !== undefined) yield [left, x];
      left = undefined;
    }
    const width = measure(character);
    if (previous) x += measure(previous + character) - previousWidth - width;
    if (character.trim()) left ??= x;
    x += width; previous = character; previousWidth = width;
  }
  if (left !== undefined) yield [left, x];
}

/** Hard blanks are separate Writer painting portions, without changing text layout. */
export function* patternUnderlineRanges(text: string, measure: (text: string) => number, spacing = 0): Generator<[number, number]> {
  if (!text.includes("\u00a0")) {
    if (text) yield [0, measure(text) + [...text].length * spacing];
    return;
  }
  let left = 0, x = 0, previous = "", previousWidth = 0;
  for (const character of text) {
    const width = measure(character);
    if (previous) x += measure(previous + character) - previousWidth - width + Math.min(0, docxPortionTracking(previous, character, spacing));
    if (character === "\u00a0" && x > left) { yield [left, x]; left = x; }
    x += width + Math.max(0, spacing);
    if (character === "\u00a0") { yield [left, x]; left = x; }
    previous = character; previousWidth = width;
  }
  if (x > left) yield [left, x];
}

/** Writer paints outlined single, thick, dotted, dashed and wave underlines over the same text portions. */
export function docxPatternUnderline(kind: number | "overline" | "double-overline", left: number, right: number, baseline: number, size: number, bold = false, italic = false, family?: DocxFontFamily, resolved?: ParsedTrueTypeFont): {segments: Iterable<Extract<PdfPathSegment, {kind: "move" | "line" | "cubic" | "rect"}>>; strokeWidth: number; dashArray?: number[]; fill?: PdfRgbColor} {
  if (kind === 1) {
    const {width, offset} = docxSingleUnderline(size, bold, italic, family, resolved);
    return {segments: [{kind: "rect", x: left, y: baseline - offset - width / 2, width: right - left, height: width}], strokeWidth: 0.25, fill: {r: 1, g: 1, b: 1}};
  }
  if (typeof kind === "number" && kind >= 5 && kind !== 16 && kind !== 17) {
    const {width, offset} = docxSingleUnderline(size, bold, italic, family, resolved, (kind >= 9 && kind <= 12) || kind === 14 || kind === 15);
    return {segments: [{kind: "move", x: left, y: baseline - offset}, {kind: "line", x: right, y: baseline - offset}], strokeWidth: width, dashArray: kind === 10 ? [] : kind === 9 || kind === 13 ? [8 * width, 2 * width] : kind === 8 || kind === 14 ? [4 * width, 2 * width, width, 2 * width, width, 2 * width] : kind === 7 || kind === 15 ? [4 * width, 2 * width, width, 2 * width] : kind === 6 || kind === 11 ? [4 * width, 2 * width] : [width]};
  }
  return {segments: docxWaveUnderline(left, right, baseline, size, bold, italic, family, resolved, kind === 17 || kind === "double-overline", kind === "overline" || kind === "double-overline"), strokeWidth: kind === 16 ? 0.15 : 0.05};
}

export function drawDocxPatternUnderline(page: PdfPage, pattern: ReturnType<typeof docxPatternUnderline>, color: PdfRgbColor): void {
  const paths: {kind: "path-op"; segments: PdfPathSegment[]; paint: "S" | "B"}[] = [];
  for (const segment of pattern.segments) {
    if (segment.kind === "move" || segment.kind === "rect") paths.push({kind: "path-op", segments: [], paint: pattern.fill ? "B" : "S"});
    paths.at(-1)!.segments.push(segment);
  }
  page.setContentAst([...page.getContentAst(), {kind: "graphics-group", ops: [
    {kind: "state-op", operator: "RG", operands: [color.r, color.g, color.b].map(value => cosNumber(value))},
    {kind: "state-op", operator: "w", operands: [cosNumber(pattern.strokeWidth)]},
    ...(pattern.dashArray ? [
      {kind: "state-op" as const, operator: "d", operands: [cosArray(pattern.dashArray.map(value => cosNumber(value))), cosNumber(0)]},
      {kind: "state-op" as const, operator: "J", operands: [cosNumber(0)]}
    ] : []),
    ...(pattern.fill ? [{kind: "state-op" as const, operator: "rg", operands: [pattern.fill.r, pattern.fill.g, pattern.fill.b].map(value => cosNumber(value))}] : []),
    ...paths
  ]}]);
}
