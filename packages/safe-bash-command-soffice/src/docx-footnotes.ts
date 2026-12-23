import { docxRotationAdvance, docxRotationMetrics } from "./docx-character-rotation.js";
import { isComplexScript } from "./docx-bidi.js";
import { isDocxSimpleScript } from "./docx-pdf-font.js";
import { docxRunFont, type DocxFontFamily } from "./docx-run-font.js";
import { docxCircleFont } from "./docx-circle-font.js";
import { formatDocxCounter } from "./retained-docx-numbering.js";
import type { DocxStoryLine, DocxStoryStyle } from "./docx-stories.js";
import type { SofficeSnapshot } from "./retained-input.js";
import { docxEmphasisMetrics, docxFontHeight, docxParagraphAscent, docxPosition } from "./docx-font-height.js";
import { docxLineAdvance, type DocxLineSpacing } from "./docx-line-spacing.js";

export type FootnoteLine<Image = never> = string | (DocxStoryLine<Image> & {table?: import("./docx-footnote-table.js").FootnoteRow<Image>; content?: {text: SofficeSnapshot; styles: SofficeSnapshot; paragraphs: SofficeSnapshot; bookmarks?: SofficeSnapshot; tables?: SofficeSnapshot}; numbering?: {source: number; value: number; start: number}; pageField?: {source: number; value: number; format: string}; fontStrike?: boolean; descent?: number; before?: number; after?: number; separatorHeight?: number; leading?: number});

export type DocxNoteLabel = {text: string; fontFamily?: DocxFontFamily};

/** Symbol nodes select their own face, independently of the surrounding run. */
export function docxNoteSymbol(font: string | undefined, character: string | undefined): DocxNoteLabel {
  if (!font || !character || character.length > 4 || !Array.from(character).every(char => "0123456789abcdefABCDEF".includes(char)))
    throw new Error("Invalid DOCX custom note symbol");
  const code = Number.parseInt(character, 16);
  if (font.trim().toLowerCase() === "symbol" && code === 0xf02a) return {text: "\uf02a", fontFamily: "OpenSymbol"};
  if (!code || code >= 0xd800 && code <= 0xdfff) throw new Error("Invalid DOCX custom note symbol");
  return {text: String.fromCharCode(code), fontFamily: docxRunFont(font)!};
}

/** Note-only formats extend the shared DOCX list counter formats. */
export function formatNoteCounter(number: number, format: string): string {
  if (format === "decimalEnclosedCircle") {
    // LibreOffice circles 1–50; larger counters keep their decimal spelling.
    if (number < 1 || number > 50) return String(number);
    return String.fromCharCode(number + (number <= 20 ? 0x245f : number <= 35 ? 0x323c : 0x328d));
  }
  if (format === "none") return "";
  if (format === "decimalZero") return String(number).padStart(2, "0");
  if (number <= 0 || format !== "chicago") return formatDocxCounter(number, format);
  const length = Math.ceil(number / 4);
  // Bound the expanded label before allocating it from an authored start.
  if (length > 16384) throw new Error("DOCX note label exceeds supported size");
  return "*†‡§"[(number - 1) % 4]!.repeat(length);
}

export function docxFootnoteParagraph<Image>(lines: readonly DocxStoryLine<Image>[], spacing: DocxLineSpacing | undefined, before: number, after: number, separatorHeight: number, paragraphFont: DocxStoryStyle): FootnoteLine<Image>[] {
  return lines.map((line, index) => {
    let ascent = line.fontAscent ?? 0, descent = line.fontDescent ?? 0;
    // Tab spans only paint decoration; they do not change the note line box.
    for (const run of line.runs) if ("text" in run && run.tabWidth === undefined) {
      if (run.rotation) {
        const metrics = docxRotationMetrics(docxRotationAdvance(run.text, run), run);
        ascent = Math.max(ascent, metrics.ascent); descent = Math.max(descent, metrics.descent);
        continue;
      }
      // Only the taller Noto fallback enlarges the authored note line.
      let fallback;
      for (const char of run.text) if (char.codePointAt(0)! > 0x3000 && (fallback = docxCircleFont(char.codePointAt(0)!))) break;
      for (const resolved of fallback ? [undefined, fallback] : [undefined]) {
        const height = docxFontHeight(run.escapementSize ?? run.size ?? 11, run.bold, run.italic, run.fontFamily, resolved);
        // Writer derives descent from separately mapped height and ascent.
        const below = height - docxParagraphAscent(run.escapementSize ?? run.size ?? 11, run.bold, run.italic, run.fontFamily, resolved);
        const offset = run.position ? docxPosition(run.position, run.size ?? 11, run.bold, run.italic, run.fontFamily) : undefined;
        const emphasis = run.emphasis ? docxEmphasisMetrics(run.emphasis, run.escapementSize ?? run.size ?? 11, run.bold, run.italic, run.fontFamily) : undefined;
        const clearance = run.border ? run.border.width + run.border.space : 0;
        ascent = Math.max(ascent, (offset?.ascent ?? emphasis?.ascent ?? height - below) + clearance);
        descent = Math.max(descent, (offset?.descent ?? emphasis?.descent ?? below) + clearance);
      }
    }
    // Inline pictures occupy their note's baseline and include the final twip.
    for (const run of line.runs) if ("image" in run) ascent = Math.max(ascent, run.height + 0.05);
    // Different runs can supply the tallest ascent and deepest descent.
    let natural = ascent + descent;
    // A trailing break leaves an empty final line in the paragraph-mark font,
    // independent of the preceding run's direct formatting.
    if (!natural) {
      natural = docxFontHeight(paragraphFont.size ?? 11, paragraphFont.bold, paragraphFont.italic, paragraphFont.fontFamily);
      descent = natural - docxParagraphAscent(paragraphFont.size ?? 11, paragraphFont.bold, paragraphFont.italic, paragraphFont.fontFamily);
    }
    // Blank fallback portions supply proportional leading, while the visible
    // portions supply the ascent/descent band and separator reservation.
    const height = spacing?.rule === "auto" && line.fontHeight
      ? docxLineAdvance(natural, undefined) + docxLineAdvance(line.fontHeight, spacing) - docxLineAdvance(line.fontHeight, undefined)
      : docxLineAdvance(natural, spacing);
    const leading = spacing?.rule === "auto" ? height - docxLineAdvance(natural, undefined) : 0;
    // Auto leading sits below the font; exact spacing places the baseline at
    // four fifths of the line box. Minimum spacing grows above the font.
    // Shaped continuation lines inherit the paragraph direction from its first line.
    return {...line, direction: line.direction ?? lines[0]?.bidi?.direction ?? "ltr", ...(index === 0 ? {separatorHeight} : {}), fontStrike: false, height,
      descent: spacing?.rule === "exact" ? height / 5 : Math.round(descent * 20) / 20 + leading,
      leading,
      before: index === 0 ? before : 0, after: index === lines.length - 1 ? after : 0};
  });
}

/** Reject structures whose visible content we cannot lay out. */
export function validateNoteElement(name: string, kind: "footnote" | "endnote", value?: string): void {
  // Complex formatting is checked against resolved text properties by the note reader.
  if (["ruby", "rubyPr", "rubyAlign", "hps", "hpsBaseText", "hpsRaise", "lid", "rt", "rubyBase"].includes(name)) return;
  if (name === "bCs" || name === "iCs" || name === "szCs") return;
  if ([kind, "p", "r", "t", "noBreakHyphen", "softHyphen", "tab", "tabs", `${kind}Ref`, "pPr", "ind", "spacing", "rPr", "pStyle", "rStyle", "rFonts", "lang", "noProof", "sz", "eastAsianLayout", "kern", "caps", "smallCaps", "w", "position", "b", "i", "color", "strike", "dstrike", "highlight", "shd", "outline", "shadow", "emboss", "imprint", "em"].includes(name)) return;
  // Hidden runs are filtered before note validation; retained resets are visible.
  if (name === "vanish" && ["0", "false", "off"].includes(value ?? "")) return;
  // A disabled run direction leaves the note's script shaping unchanged.
  if (name === "rtl" && ["0", "false", "off"].includes(value ?? "")) return;
  if (name === "bdr" && ["single", "double", "dotted", "dashed", "none", "nil"].includes(value ?? "")) return;
  if (name === "vertAlign" && ["superscript", "subscript", "baseline"].includes(value ?? "")) return;
  if (name === "bidi" && [undefined, "0", "1", "false", "true", "off", "on"].includes(value)) return;
  if (name === "jc" && ["left", "center", "right", "both", "distribute"].includes(value ?? "")) return;
  if (name === "u" && [undefined, "single", "double", "words", "wave", "wavyDouble", "wavyHeavy", "dotted", "dottedHeavy", "dash", "dotDash", "dashDotHeavy", "dotDotDash", "dashDotDotHeavy", "dashLong", "dashLongHeavy", "dashedHeavy", "thick", "none"].includes(value)) return;
  if (name === "cr" || name === "br" && [undefined, "textWrapping"].includes(value)) return;
  if (kind === "endnote" && (name === "br" && value === "page" ||
      name === "pageBreakBefore" && [undefined, "0", "1", "false", "true", "off", "on"].includes(value))) return;
  throw new Error(`Unsupported DOCX ${kind} content: ${name}`);
}

/** Admit plain inline pictures; effects must never disappear silently. */
export function validateNotePictureElement(name: string, attributes: Record<string, string | undefined>): void {
  if (!["drawing", "inline", "extent", "effectExtent", "docPr", "cNvGraphicFramePr", "graphicFrameLocks", "graphic", "graphicData", "pic", "nvPicPr", "cNvPr", "cNvPicPr", "picLocks", "blipFill", "blip", "stretch", "fillRect", "spPr", "xfrm", "off", "ext", "prstGeom", "avLst"].includes(name)
    || name === "xfrm" && ["rot", "flipH", "flipV"].some(key => ![undefined, "0", "false", "off"].includes(attributes[key]))
    || ["effectExtent", "fillRect"].includes(name) && ["l", "t", "r", "b"].some(key => ![undefined, "0"].includes(attributes[key]))
    || name === "prstGeom" && attributes.prst !== "rect")
    throw new Error(`Unsupported DOCX note picture: ${name}`);
}

export function validateNoteSetting(name: string, value: string | undefined, kind: "footnote" | "endnote"): void {
  if (name === "numFmt" && ["decimal", "decimalZero", "decimalEnclosedCircle", "upperRoman", "lowerRoman", "upperLetter", "lowerLetter", "chicago"].includes(value ?? "")) return;
  if (kind === "endnote" && name === "numFmt" && value === "none") return;
  if (name === "numStart") {
    if (!value || !Array.from(value).every(char => char >= "0" && char <= "9") || !Number.isSafeInteger(Number(value)) || Number(value) > 2147483647)
      throw new Error(`Invalid DOCX ${kind} starting number`);
    return;
  }
  if (kind === "footnote" && name === "numRestart" && (value === "continuous" || value === "eachPage")) return;
  if (kind === "endnote" && name === "pos" && (value === "docEnd" || value === "sectEnd")) return;
  throw new Error(`Unsupported DOCX ${kind} settings: ${name}`);
}

export function footnoteHeight<Image>(lines: readonly FootnoteLine<Image>[]): number {
  let height = 0, after = 0, previousLeading = 0;
  for (const line of lines) {
    height += (typeof line === "string" ? 15 : line.height) + Math.max(after, typeof line === "string" ? 0 : line.before ?? 0);
    if (typeof line !== "string" && line.separatorHeight === undefined) height += (line.leading ?? 0) - previousLeading;
    previousLeading = typeof line === "string" ? 0 : line.leading ?? 0;
    after = typeof line === "string" ? 0 : line.after ?? 0;
  }
  return height;
}

/** The print boundary anchors the final descent; paragraph gaps sit between lines. */
export function footnoteBaselines<Image>(lines: readonly FootnoteLine<Image>[], bottom: number): number[] {
  const baselines = new Array<number>(lines.length);
  let y = bottom, nextAscent = 0, nextBefore = 0;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    const descent = typeof line === "string" ? 11 * 0.25 : line.descent ?? line.runs.reduce((maximum, run) => "text" in run ? Math.max(maximum, (run.size ?? 11) * 0.25) : maximum, 0);
    if (index < lines.length - 1) {
      const next = lines[index + 1]!;
      // Within a paragraph, proportional leading belongs to the incoming line.
      const leading = typeof next !== "string" && next.separatorHeight === undefined
        ? (next.leading ?? 0) - (typeof line === "string" ? 0 : line.leading ?? 0) : 0;
      y += nextAscent + descent + leading + Math.max(nextBefore, typeof line === "string" ? 0 : line.after ?? 0);
    }
    else if (typeof line !== "string" && line.descent !== undefined) y += descent - (line.leading ?? 0);
    baselines[index] = y;
    nextAscent = (typeof line === "string" ? 15 : line.height) - descent;
    nextBefore = typeof line === "string" ? 0 : line.before ?? 0;
  }
  return baselines;
}

/** Word's default rule starts 60% down the default-font spacing above the
 * note print area. Round to twips before converting back to PDF coordinates. */
export function docxNoteSeparator(left: number, width: number, printTop: number, spacing: number) {
  const twips = Math.round(spacing * 20);
  return {x: left, y: printTop + (twips - Math.trunc(twips * 0.6)) / 20 - 0.5,
    width: Math.min(144, width), height: 0.5, fill: {r: 0, g: 0, b: 0}, stroke: {r: 0, g: 0, b: 0}, strokeWidth: 0.1};
}

/** Admit complex formatting supported by the shared note shaper. */
export function validateNoteComplexProperty(text: string, kind: "footnote" | "endnote", property: "bCs" | "iCs" | "szCs"): void {
  // The shared note shaper retains and applies complex-script size.
  if (property === "szCs") return;
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    // Reuse the same Hebrew/Arabic admission as the body and story shaper.
    if (property === "iCs" && isComplexScript(cp)) continue;
    if (cp >= 0x590 && !isDocxSimpleScript(cp) && !(property === "bCs" && cp < 0x700))
      throw new Error(`Unsupported DOCX ${kind} content: ${property}`);
  }
}
