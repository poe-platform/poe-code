import {docxEmojiFonts, needsEmojiShaping} from "./docx-emoji-font.js";
import { docxRunFont } from "./docx-run-font.js";
import { docxCombineBrackets } from "./docx-combine-brackets.js";
import { docxRotationMetrics } from "./docx-character-rotation.js";
import {continuesRunKerning, fontPairKerning, runKerning} from "./pptx-kerning.js";
import {docxTrackedGlyphs} from "./docx-tracked-glyphs.js";
import { docxCircleFont } from "./docx-circle-font.js";
import {docxMathRise, docxMathSize} from "./docx-math.js";
import { docxDisplayUppercase } from "./docx-small-caps.js";
import {sameRunBorder, type DocxRunBorder} from "./docx-run-border.js";
import {docxFitSpacing, docxRunWidth, sameDocxRunProperties} from "./docx-run-size.js";
import {docxFontHeight, docxParagraphAscent, docxScript, rtfSuperscript} from "./docx-font-height.js";
import createBidi, {type Bidi} from "bidi-js";
import fontkit, {type Font, type GlyphRun} from "@pdf-lib/fontkit";
import {PdfError, type ParsedTrueTypeFont} from "@poe-code/pdf-ast";
import {yieldTurn} from "safe-bash-contracts/yield";
import {docxEmbeddedFont, docxPdfFont, docxTypographicSpaces} from "./docx-pdf-font.js";
import type {RetainedImage, RetainedTextBlocks} from "./retained-blocks.js";

const bidi = (createBidi as unknown as () => Bidi)();
type Style = ReturnType<NonNullable<RetainedTextBlocks["styles"]>> extends AsyncIterable<infer T> ? T : never;
const metrics = new Map<ParsedTrueTypeFont, Font>();
export const isComplexScript = (cp: number) => cp >= 0x590 && cp <= 0x5ff || cp >= 0x600 && cp <= 0x6ff || cp >= 0x750 && cp <= 0x77f || cp >= 0x8a0 && cp <= 0x8ff;
// Common Latin accents still require a glyph in the selected bundled face.
const isLatinMark = (cp: number) => cp >= 0x300 && cp <= 0x304 || cp >= 0x306 && cp <= 0x308
  || cp >= 0x30a && cp <= 0x30c || cp === 0x323 || cp === 0x327 || cp === 0x328;
const control = (cp: number) => cp === 0x61c || cp === 0x200e || cp === 0x200f || cp >= 0x202a && cp <= 0x202e || cp >= 0x2066 && cp <= 0x2069;
export interface DocxShapedGlyph<T = Style> {
  font: ParsedTrueTypeFont; primaryFont?: ParsedTrueTypeFont | undefined; id: number; unicode: string; x: number; y: number; advance: number; size: number;
  kerningPaintOffset?: number;
  bidiOriginOffset?: number; notePaintOffset?: number; bodyPaintOffset?: number; spaceExpansion?: number; style: T | undefined; skew: number; index: number; paintIndex?: number; actualText?: string; cluster?: {text: string}; baselineRise?: number; citationSize?: number; rotation?: number; rotationMetrics?: {ascent: number; descent: number}; rubyMetrics?: {ascent: number; descent: number; textHeight: number}; combineMetrics?: {ascent: number; descent: number};
}

export type DocxShapedTab<T = Style> = Pick<DocxShapedGlyph<T>, "font" | "style" | "size" | "x" | "advance">;

export interface DocxShapedBorder {
  border: DocxRunBorder; left: number; right: number; top: number; bottom: number;
  joinLeft: boolean; joinRight: boolean;
}

/** Resolve a paragraph once, then reorder and reshape only its wrapped lines.
 * The synchronous Unicode resolver and fontkit have a fixed working-set ceiling;
 * document text and output continue to live in caller-owned paged storage. */
export async function docxBidiParagraph(stream: () => AsyncIterable<Uint8Array>, runs: (() => AsyncIterable<Style>) | undefined, heading: boolean, signal: AbortSignal, direction: "ltr" | "rtl" = "ltr", paragraphFont?: Partial<Pick<Style, "size" | "bold" | "italic" | "fontFamily">>, roundRtlWidths = false) {
  let needed = direction === "rtl", optionalNote = false;
  if (!needed) {
    const decoder = new TextDecoder();
    for await (const bytes of stream()) {
      signal.throwIfAborted();
      if ([...decoder.decode(bytes, {stream: true})].some(char => char.codePointAt(0)! > 0x3000 && docxCircleFont(char.codePointAt(0)!) || isComplexScript(char.codePointAt(0)!) || isLatinMark(char.codePointAt(0)!) || needsEmojiShaping(char.codePointAt(0)!) || control(char.codePointAt(0)!))) { needed = true; break; }
      await yieldTurn(signal);
    }
  }
  if (!needed && runs) {
    let noteKerning = false, ordinaryNote = true;
    for await (const style of runs()) {
      signal.throwIfAborted();
      // Retained endnote styles can include earlier paragraphs' spans.
      if (style.start + style.length <= 0) continue;
      if (style.ruby || style.combine) { needed = true; break; }
      noteKerning ||= !!style.noteLabel && !!style.autoKerning;
      ordinaryNote &&= !style.outline && !style.shadow && !style.emboss && !style.imprint && !style.border
        && !style.verticalAlign && !style.rotation && style.position === undefined
        && !style.characterSpacing && (style.horizontalScale ?? 100) === 100;
    }
    optionalNote = !needed && noteKerning && ordinaryNote;
    needed ||= optionalNote;
  }
  if (!needed) return undefined;
  let text = "";
  const decoder = new TextDecoder();
  for await (const bytes of stream()) {
    signal.throwIfAborted();
    const value = decoder.decode(bytes, {stream: true});
    if (text.length + value.length > 65536) {
      // Long ordinary notes retain the bounded Latin shaping route.
      if (optionalNote) return undefined;
      throw new RangeError("Word PDF bidi paragraph working limit exceeded");
    }
    text += value;
    await yieldTurn(signal);
  }
  text += decoder.decode();
  const styles: Style[] = [];
  if (runs) for await (const style of runs()) {
    signal.throwIfAborted();
    if (styles.length >= 65536) {
      if (optionalNote) return undefined;
      throw new RangeError("Word PDF bidi style working limit exceeded");
    }
    styles.push(style);
  }
  return docxBidiText(text, styles, heading, signal, direction, paragraphFont, true, false, roundRtlWidths);
}

/** Shared bounded shaping for retained and buffered Word PDF output. Style offsets are UTF-8 bytes. */
export function docxBidiText<T extends Pick<Style, "outline" | "shadow" | "emboss" | "imprint" | "checkbox" | "documentField" | "pageField" | "ruby" | "rotation" | "combineBrackets" | "combine" | "color" | "autoKerning" | "rtfNoLigatures" | "math" | "citationSize" | "footnoteReference" | "noteLabel" | "border" | "start" | "length" | "bold" | "italic" | "italicCs" | "fontFamilyCs" | "boldCs" | "size" | "sizeCs" | "smallCaps" | "turkishCase" | "horizontalScale" | "characterSpacing" | "verticalAlign" | "fontFamily"> & {image?: Pick<RetainedImage, "width" | "height" | "margins" | "characterPosition"> | undefined; uri?: unknown}>(text: string, styles: readonly T[], heading: boolean, signal: AbortSignal, direction: "ltr" | "rtl" = "ltr", paragraphFont?: Partial<Pick<Style, "size" | "bold" | "italic" | "fontFamily">>, shapeKerning = true, roundFootnotePortions = false, roundRtlWidths = false, shapeLigatures = false) {
  // Buffered body output uses this shaper for pairs; table painters handle
  // ordinary pairs themselves, retaining their portion and device-rounding rules.
  // Retained Latin windows admit GSUB separately; they do not enable pair kerning.
  // The ordinary border painter already handles pairs, joined runs and wrapping.
  // Reserve shaped border portions for text that actually requires shaping.
  const bordered = styles.some(style => style.border);
  let needed = shapeLigatures || direction === "rtl" || styles.some(style => style.ruby || shapeKerning && style.autoKerning && !bordered || style.combine);
  for (const char of text) if (char.codePointAt(0)! > 0x3000 && docxCircleFont(char.codePointAt(0)!) || isComplexScript(char.codePointAt(0)!) || isLatinMark(char.codePointAt(0)!) || needsEmojiShaping(char.codePointAt(0)!) || control(char.codePointAt(0)!)) { needed = true; break; }
  if (!needed) return undefined;
  if (text.length > 65536) throw new RangeError("Word PDF bidi paragraph working limit exceeded");
  if (styles.length > 65536) throw new RangeError("Word PDF bidi style working limit exceeded");
  const emojiFonts = docxEmojiFonts(text);
  const byteOffsets: number[] = [], indices = new Map<number, number>();
  let rendered = "";
  const selected: {font?: ParsedTrueTypeFont; primaryFont?: ParsedTrueTypeFont | undefined; style: T | undefined; size: number; skew: number; complexScript: boolean; attached?: boolean; baselineRise?: number; citationSize?: number; rotation?: number; rotationMetrics?: {ascent: number; descent: number}; rubyMetrics?: {ascent: number; descent: number; textHeight: number}; combineMetrics?: {ascent: number; descent: number}}[] = [];
  let byte = 0, styleIndex = 0;
  let previousHebrew = false, previousStyle: T | undefined;
  for (let i = 0; i < text.length;) {
    signal.throwIfAborted();
    const cp = text.codePointAt(i)!, char = String.fromCodePoint(cp);
    while (styles[styleIndex] && styles[styleIndex]!.start + styles[styleIndex]!.length <= byte) styleIndex++;
    const style = styles[styleIndex] && styles[styleIndex]!.start <= byte ? styles[styleIndex] : undefined;
    if (cp === 0xfffc && (style?.image || style?.math || style?.checkbox !== undefined)) {
      indices.set(byte, rendered.length);
      byteOffsets.push(byte);
      selected.push({style, size: style.size ?? (heading ? 18 : 11), skew: 0, complexScript: false});
      rendered += char;
      byte += 3; i++;
      previousHebrew = false; previousStyle = style;
      continue;
    }
    // Neutral spaces retain the preceding script across character-property
    // boundaries, even when bidi resolves them LTR. Use the current run's
    // resolved complex face/size, including language-specific defaults.
    const complexScript: boolean = isComplexScript(cp) || char === " " && !!selected[rendered.length - 1]?.complexScript;
    const complex = isComplexScript(cp) || char === " " && complexScript && (style?.fontFamilyCs !== undefined || style === selected[rendered.length - 1]?.style && style?.sizeCs !== undefined && style.sizeCs !== (style.size ?? (heading ? 18 : 11)));
    const hebrew: boolean = cp >= 0x590 && cp <= 0x5ff || char === " " && complex && previousHebrew && style === previousStyle;
    previousHebrew = hebrew; previousStyle = style;
    const display = style?.smallCaps ? docxDisplayUppercase(char, style.turkishCase) : char;
    const bold = style?.bold ?? heading, italic = !!style?.italic;
    const previous = selected[rendered.length - 1];
    // Paint properties belong to each source run, but a compatible Latin mark
    // needs its base's shaping context and reduced small-caps size.
    const attached = (isLatinMark(cp) || emojiFonts.has(i) && emojiFonts.get(i - 1) === emojiFonts.get(i)) && previous &&
      (["bold", "italic", "fontFamily", "size", "smallCaps", "turkishCase", "verticalAlign",
        "rotation", "combineBrackets", "combine", "horizontalScale", "characterSpacing", "autoKerning"] as const).every(key => previous.style?.[key] === style?.[key])
      && sameRunBorder(previous.style?.border, style?.border) ? previous : undefined;
    // These qualified CTL families share DejaVu glyph coverage, independently
    // of the Western face. Noto keeps its primary metrics and its separate space face.
    const complexFamily = style?.fontFamilyCs === "DejaVu Sans" || style?.fontFamilyCs === "Noto Sans" ? "DejaVu Sans" : style?.fontFamily;
    const simple = emojiFonts.get(i) ?? attached?.font ?? (isLatinMark(cp) ? docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", style?.fontFamily) : complex && char === " " && style?.fontFamilyCs === "Noto Sans" ? docxEmbeddedFont("Regular", "Noto Sans") : complex || control(cp) ? docxEmbeddedFont(hebrew && style?.italicCs ? style.boldCs ? "UnicodeBoldItalic" : "UnicodeItalic" : style?.boldCs ? "UnicodeBold" : "Unicode", complexFamily) : docxPdfFont(display, bold, italic, style?.fontFamily));
    let font = typeof simple !== "string" ? simple : simple === "standard"
      ? docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", style?.fontFamily) : docxEmbeddedFont("Unicode", style?.fontFamily);
    // Keep primary line metrics independent of the fallback used to draw glyphs.
    // Authored ffi may use NotoSerif's outline without enlarging the selected
    // Western face's line band, just as on the unshaped plain-text path.
    const primaryFont = complexScript && style?.fontFamilyCs
      ? docxEmbeddedFont(style.boldCs ? style.italicCs ? "BoldItalic" : "Bold" : style.italicCs ? "Italic" : "Regular", docxRunFont(style.fontFamilyCs))
      : cp === 0xfb03 && display === char ? docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", style?.fontFamily) : undefined;
    if (complex && primaryFont?.getGlyphId(cp)) {
      // Arabic keeps Writer's synthesized italic, independently of its selected family.
      font = !hebrew && style?.italicCs ? docxEmbeddedFont(style.boldCs ? "Bold" : "Regular", docxRunFont(style.fontFamilyCs)) : primaryFont;
    }
    if (isLatinMark(cp) && !font.getGlyphId(cp)) {
      const fallback = docxEmbeddedFont(bold ? italic ? "UnicodeBoldItalic" : "UnicodeBold" : italic ? "UnicodeItalic" : "Unicode");
      // A mark needs the base and any preceding marks in the same font for
      // positioning. Keep real formatting boundaries and per-run paint intact.
      let start = rendered.length;
      if (attached) {
        start--;
        while (start > 0 && selected[start]!.attached) start--;
      }
      if (fallback.getGlyphId(cp) && [...rendered.slice(start)].every(char => fallback.getGlyphId(char.codePointAt(0)!))) {
        font = fallback;
        for (let j = start; j < rendered.length; j++) selected[j]!.font = fallback;
      }
    }
    for (const character of display) {
      const codePoint = character.codePointAt(0)!;
      if (!control(codePoint) && codePoint !== 0xfe0f && !font.getGlyphId(codePoint) && character.trim()) throw new PdfError("E_CAPABILITY", `Word PDF has no supported font for U+${codePoint.toString(16).toUpperCase()}`);
    }
    // The tall circled-number fallback owns the reference line band and rise.
    const circle = cp > 0x3000 ? docxCircleFont(cp) : undefined;
    const citation = circle && style?.citationSize !== undefined ? rtfSuperscript(style.citationSize, false, false, "Noto Sans") : undefined;
    const size = attached?.size ?? docxScript((complex ? style?.sizeCs : undefined) ?? style?.size ?? (heading ? 18 : 11), style?.verticalAlign, bold, italic, style?.fontFamily).size * (display !== char ? 0.8 : 1);
    // Writer synthesizes complex-script italic on the regular Arabic face.
    const skew = complex && !hebrew && style?.italicCs ? 0.3462535606 : 0;
    // Rendered capitals may expand; every rendered code unit keeps
    // its authored UTF-8 offset for style selection and line wrapping.
    indices.set(byte, rendered.length);
    for (let j = 0; j < display.length; j++) {byteOffsets.push(byte); selected.push({font, primaryFont, style, size, skew, complexScript, attached: !!attached, ...(citation ? {citationSize: style!.citationSize!, baselineRise: citation.baselineRise} : {})});}
    rendered += display;
    if (rendered.length > 65536) throw new RangeError("Word PDF bidi paragraph working limit exceeded");
    byte += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4; i += char.length;
  }
  text = rendered;
  // Resolve references as neutral field anchors, while retaining their label
  // text and byte offsets for shaping, wrapping and PDF extraction.
  // A note label uses a strong RTL anchor at the paragraph edge, but its
  // original characters still own shaping and PDF text.
  const bidiText = text.split("").map((char, index) => selected[index]?.style?.noteLabel && direction === "rtl" ? "\u05d0" : selected[index]?.style?.footnoteReference ? "\ufffc" : char).join("");
  const embedding = bidi.getEmbeddingLevels(bidiText, direction);
  // Writer assigns embedded numeric runs (and their RTL punctuation) the
  // surrounding complex script. Resolve this before measuring or wrapping.
  // A strong Latin character keeps its whole embedding run Western.
  for (let start = 0; start < text.length;) {
    signal.throwIfAborted();
    const level = embedding.levels[start]!;
    let end = start, latin = false, hebrew = false;
    while (end < text.length && embedding.levels[end] === level) {
      const type = bidi.getBidiCharTypeName(bidiText[end]!);
      if (type === "L") latin = true;
      const cp = text.codePointAt(end)!;
      if (cp >= 0x590 && cp <= 0x5ff) hebrew = true;
      end++;
    }
    for (let i = start; i < end; i++) {
      const item = selected[i]!, char = text[i]!;
      const style = item.style;
      if (style?.noteLabel) {
        // The note label starts at the paragraph edge, independently of its
        // neighboring text. Latin labels keep their Western face; RTL digits
        // use the label's resolved complex-script font and size.
        if (direction === "rtl" && char >= "0" && char <= "9") {
          item.font = style.fontFamilyCs === "Noto Sans" ? docxEmbeddedFont("Regular", "Noto Sans")
            : docxEmbeddedFont(style.boldCs ? "UnicodeBold" : "Unicode", style.fontFamily);
          item.size = style.sizeCs ?? style.size ?? (heading ? 18 : 11);
          item.skew = style.italicCs ? 0.3462535606 : 0;
          item.complexScript = true;
        }
        continue;
      }
      // A body reference keeps a neutral anchor and an LTR label; its font
      // script follows the paragraph even beside Latin text.
      if (style?.footnoteReference) {
        if (direction === "rtl") {
          item.font = docxEmbeddedFont(style.boldCs ? "UnicodeBold" : "Unicode", style.fontFamily);
          item.skew = style.italicCs ? 0.3462535606 : 0;
          item.complexScript = true;
          if (style.citationSize !== undefined) {
            item.citationSize = style.sizeCs ?? style.citationSize;
            const script = rtfSuperscript(item.citationSize, !!style.boldCs, false, "DejaVu Sans");
            item.size = script.size;
            item.baselineRise = script.baselineRise;
          }
        }
        continue;
      }
      // Numeric script overrides stop at the embedding boundary; a following
      // Latin segment keeps the space's original Western font and metrics.
      const trailing = i > start && char === " " && selected[i - 1]?.complexScript && style === selected[i - 1]?.style
        && (style?.fontFamilyCs !== undefined && style.fontFamilyCs !== "Noto Sans" || style?.sizeCs !== undefined && style.sizeCs !== (style.size ?? (heading ? 18 : 11)));
      // Neutral spaces inside a resolved RTL segment use its authored CTL face,
      // including the logical space before Hebrew/Arabic. Keep omitted-font fallback.
      const rtlSpace = char === " " && level % 2 === 1 && style?.fontFamilyCs !== undefined;
      if (!item.font || item.complexScript || control(char.codePointAt(0)!)
        || !(rtlSpace || trailing || char !== " " && level > 0 && !latin)) continue;
      item.font = char === " " && style?.fontFamilyCs === "Noto Sans" ? docxEmbeddedFont("Regular", "Noto Sans") : docxEmbeddedFont(rtlSpace && hebrew && style?.italicCs ? style.boldCs ? "UnicodeBoldItalic" : "UnicodeItalic" : style?.boldCs ? "UnicodeBold" : "Unicode", style?.fontFamily);
      item.skew = !(rtlSpace && hebrew) && style?.italicCs ? 0.3462535606 : 0;
      if (style?.fontFamilyCs) {
        const font = docxEmbeddedFont(style.italicCs ? style.boldCs ? "BoldItalic" : "Italic" : style.boldCs ? "Bold" : "Regular", docxRunFont(style.fontFamilyCs));
        if (font.getGlyphId(char.codePointAt(0)!)) {item.font = font; item.skew = 0;}
      }
      item.size = docxScript(style?.sizeCs ?? style?.size ?? (heading ? 18 : 11), style?.verticalAlign,
        style?.bold ?? heading, !!style?.italic, style?.fontFamily).size;
      item.complexScript = true;
    }
    start = end;
  }
  for (const item of selected) if (item.style?.combine) {
    item.size /= 2;
    const ascent = docxParagraphAscent(item.size, false, false, undefined, item.font);
    const height = docxFontHeight(item.size, false, false, undefined, item.font);
    item.combineMetrics = {ascent: 2 * ascent, descent: 2 * (height - ascent)};
  }
  byteOffsets[text.length] = byte; indices.set(byte, text.length);
  const hasTabs = text.includes("\t");
  const hasLatinMarks = [...text].some(char => isLatinMark(char.codePointAt(0)!));
  // Preserve ordinary Latin-only painters and unqualified formatting transitions.
  const paintStyle = selected.find((_, index) => text[index] !== "\t")?.style;
  const hasComplexScript = selected.some(item => item.complexScript);
  // Ordinary body Latin can shape optional f clusters across equivalent runs,
  // including when pair kerning is enabled. Keep other script contexts scoped
  // to their existing portion rules.
  const continuousLatin = direction === "ltr" && !hasComplexScript
    && [...text].every(char => char >= " " && char <= "~")
    && ["ff", "fi", "fl", "ft"].some(pair => text.includes(pair));
  const hasNoteLabel = selected.some(item => item.style?.noteLabel);
  const notePaint = hasNoteLabel && direction === "ltr" && !hasComplexScript && selected.every(({style}) => !style || !style.outline && !style.shadow
    && !style.emboss && !style.imprint && !style.border && !style.verticalAlign
    && !style.rotation && !style.combine && !style.ruby);
  const uniformMixedScript = hasComplexScript
    && selected.every((item, index) => text[index] === "\t" || item.style === selected[index - 1]?.style
      || sameDocxRunProperties(item.style, paintStyle));
  const arabicRtl = roundRtlWidths && direction === "rtl" && uniformMixedScript && !hasTabs
    && [...text].some(char => char >= "ء" && char <= "ي")
    && [...text].every(char => char === " " || char >= "ء" && char <= "ي"
      || char >= "A" && char <= "Z" || char >= "a" && char <= "z");
  const shape = (first: number, end: number, tabs?: ReadonlyMap<number, number>) => {
    const runs: {first: number; end: number; glyphs: DocxShapedGlyph<T>[]; width: number; roundedWidth?: boolean; rubyFitWidth?: number; border?: DocxShapedBorder; image?: NonNullable<T["image"]>; math?: NonNullable<T["math"]>; checkbox?: {checked: boolean; size: number; style: T}}[] = [];
    let colorStyle: T | undefined, colorOffset = 0;
    for (let start = first; start < end;) {
      signal.throwIfAborted();
      if (tabs?.has(byteOffsets[start]!)) {
        runs.push({first: start, end: start + 1, glyphs: [], width: 0});
        start++;
        continue;
      }
      const {font, style, size, skew, baselineRise, citationSize} = selected[start]!;
      if (!font && style?.checkbox !== undefined) {
        runs.push({first: start, end: start + 1, glyphs: [], width: docxFontHeight(size, style.bold ?? heading, !!style.italic, style.fontFamily), checkbox: {checked: style.checkbox, size, style}});
        start++;
        continue;
      }
      if (!font && style?.image) {
        const image = style.image;
        runs.push({first: start, end: start + 1, glyphs: [], width: image.characterPosition ? 0 : image.width + (image.margins?.left ?? 0) + (image.margins?.right ?? 0), image});
        start++;
        continue;
      }
      if (!font && style?.math) {
        runs.push({first: start, end: start + 1, glyphs: [], width: style.math.width * docxMathSize, math: style.math});
        start++;
        continue;
      }
      if (!font) throw new Error("Missing bidi text font");
      let engine = metrics.get(font);
      if (!engine) {engine = fontkit.create(font.bytes) as Font; metrics.set(font, engine);}
      const level = style?.footnoteReference || style?.noteLabel ? 0 : embedding.levels[start]!;
      // Equal Word body properties keep Western PDF adjustments continuous.
      // Keep source styles/offsets on each glyph, and retain CTL shaping, marks,
      // fields, transforms and shared hosts' existing portion boundaries.
      const continuousWestern = (roundRtlWidths || notePaint) && !(level % 2) && !selected[start]!.complexScript
        && !hasTabs && !hasLatinMarks && !skew && !baselineRise
        && !style?.documentField && !style?.pageField && !style?.footnoteReference && !style?.noteLabel
        && !style?.rotation && !style?.combine && !style?.ruby && !style?.border
        && (!style?.smallCaps || notePaint) && !style?.verticalAlign && (!style?.autoKerning || continuousLatin || notePaint) && !style?.characterSpacing
        && (style?.horizontalScale ?? 100) === 100;
      let stop = start + 1, firstF = start, colorLigatures = false;
      while (stop < end && !(style?.combine && ("\n\r\t".includes(text[start]!) || "\n\r\t".includes(text[stop]!))) && !tabs?.has(byteOffsets[stop]!) && (style?.footnoteReference || style?.noteLabel || embedding.levels[stop] === level) && selected[stop]!.font === font && selected[stop]!.size === size && selected[stop]!.skew === skew) {
        if (text[stop - 1] !== "f") firstF = stop;
        const next = selected[stop]!.style;
        if ((next !== style || next?.color !== selected[stop - 1]!.style?.color) && !selected[stop]!.attached) {
          if (!continuousWestern || selected[stop]!.complexScript || "\t\r\n".includes(text[stop]!) || next?.uri !== style?.uri) break;
          if (!sameDocxRunProperties(next, style) || next?.color !== selected[stop - 1]!.style?.color) {
            if (!continuousLatin || !style || !next || style.rtfNoLigatures !== undefined || next.uri !== style.uri
                || !sameDocxRunProperties({...next, color: style.color}, style)) break;
            if (next.color !== selected[stop - 1]!.style?.color) {
              // Confirm a real substitution across this paint boundary. Keep
              // the preceding f-pair phase without copying a long f sequence.
              if (text[stop - 1] !== "f" || !"filt".includes(text[stop]!)) break;
              const from = stop - Math.min(stop - firstF, 2 + (stop - firstF) % 2);
              const probe = engine.layout(text.slice(from, Math.min(end, stop + 2)));
              let offset = from, crosses = false;
              for (const glyph of probe.glyphs) {
                const unicode = String.fromCodePoint(...glyph.codePoints);
                const length = unicode === "ﬁ" ? 2 : unicode === "ﬃ" ? 3 : unicode.length;
                crosses ||= offset < stop && offset + length > stop;
                offset += length;
              }
              if (!crosses) break;
              colorLigatures = true;
            }
          }
        }
        stop++;
      }
      let value = "";
      if (!colorLigatures || !colorStyle || style?.uri !== colorStyle.uri
          || !sameDocxRunProperties(style && {...style, color: colorStyle.color}, colorStyle)) colorOffset = 0;
      colorStyle = colorLigatures ? style : undefined;
      for (const char of text.slice(start, stop)) if (!control(char.codePointAt(0)!))
        value += level % 2 ? bidi.getMirroredCharacter(char) ?? char : char;
      // fontkit 1.1.1 implements these arguments but omits them from its declarations.
      const latinMarks = [...value].some(char => isLatinMark(char.codePointAt(0)!));
      // Composition cannot consume a mark owned by a different paint color.
      const separatePaint = selected.slice(start, stop).some(item => item.style?.color !== style?.color);
      // Writer's fixed-spacing rule applies to every shaped run:
      // suppress only optional liga/clig, independently of pair kerning. Required
      // shaping and mark composition remain enabled.
      const shaped = (engine.layout as (text: string, features: {kern?: false; ccmp?: false; liga?: false; clig?: false} | undefined, script: undefined, language: undefined, direction: "ltr" | "rtl") => GlyphRun)(latinMarks && !separatePaint ? value.normalize("NFC") : value, {...(style?.autoKerning ? {} : {kern: false as const}), ...(separatePaint ? {ccmp: false as const} : {}), ...(style?.characterSpacing || shapeLigatures && style?.rtfNoLigatures ? {liga: false as const, clig: false as const} : {})}, undefined, undefined, level % 2 ? "rtl" : "ltr");
      const scale = size / engine.unitsPerEm, widthScale = scale * (style?.horizontalScale ?? 100) / 100;
      // Writer's frame/run direction XOR (fntcache.cxx) and right-aligned
      // DrawOffset (vcl text.cxx) change the origin by one 720dpi device pixel.
      // Keep this out of advances, anchors and fitting; only horizontal DOCX
      // body painters consume it.
      const bidiOriginOffset = ((level % 2) - (direction === "rtl" ? 1 : 0)) * 0.1;
      let x = 0;
      const glyphs = shaped.glyphs.map((glyph, index): DocxShapedGlyph<T> => {
        const position = shaped.positions[index]!;
        // Writer keeps an uncomposed small-caps mark at the authored size,
        // attached to the reduced capital's advance. Composed glyphs stay reduced.
        const markScale = style?.smallCaps && isLatinMark(glyph.codePoints[0]!) && !position.xAdvance
          && size === docxScript(style.size ?? (heading ? 18 : 11), style.verticalAlign, style.bold ?? heading, !!style.italic, style.fontFamily).size * 0.8 ? 1.25 : 1;
        // Raw font bytes cannot carry the selected face's synthetic blank mapping.
        // Restore only a qualified missing blank, leaving real shaping intact.
        const unicode = String.fromCodePoint(...glyph.codePoints);
        const blank = !glyph.id && docxTypographicSpaces.has(unicode) ? font.getGlyphId(glyph.codePoints[0]!) : 0;
        const advance = blank ? font.getAdvanceWidthUnits(blank) : position.xAdvance;
        const item = {font, bidiOriginOffset, id: blank || glyph.id, unicode, index: start,
          x: x + position.xOffset * widthScale * markScale, y: position.yOffset * scale * markScale, advance: advance * widthScale, size: size * markScale, style, skew, ...(baselineRise === undefined ? {} : {baselineRise, citationSize})};
        x += item.advance;
        return item;
      });
      const logicalGlyphs = level % 2 ? [...glyphs].reverse() : glyphs;
      let index = start;
      for (const glyph of logicalGlyphs) {
        while (index < stop && control(text.codePointAt(index)!)) index++;
        // fontkit caches glyph metadata by ID. Authored fi/ffi and optional
        // ASCII ligatures share outlines, but their source lengths differ.
        // Restore these two qualified identities before assigning source offsets.
        const literal = text[index];
        if ((literal === "ﬁ" || literal === "ﬃ") && glyph.id === font.getGlyphId(literal.codePointAt(0)!)) glyph.unicode = literal;
        else if (glyph.unicode === "ﬁ" || glyph.unicode === "ﬃ") {
          const ascii = glyph.unicode === "ﬁ" ? "fi" : "ffi";
          if (text.startsWith(ascii, index)) glyph.unicode = ascii;
        }
        glyph.index = index;
        glyph.style = selected[index]!.style;
        glyph.primaryFont = selected[index]!.primaryFont;
        const decomposed = glyph.unicode.normalize("NFD");
        const original = text.slice(index, index + decomposed.length);
        index += latinMarks && original.normalize("NFC") === glyph.unicode.normalize("NFC") ? original.length : glyph.unicode.length;
      }
      // Fontkit keeps Arabic marks as zero-advance glyphs, including marks
      // inside a lam-alef ligature. Their source belongs to one extraction
      // cluster, even when every glyph already has a correct ToUnicode entry.
      for (let i = 0; i < logicalGlyphs.length; i++) {
        const base = logicalGlyphs[i]!;
        if (!base.advance || ![...base.unicode].every(char => char.codePointAt(0)! >= 0x620 && char.codePointAt(0)! <= 0x64a)) continue;
        let end = i + 1;
        while (end < logicalGlyphs.length && !logicalGlyphs[end]!.advance
            && [...logicalGlyphs[end]!.unicode].every(char => char.codePointAt(0)! >= 0x64b && char.codePointAt(0)! <= 0x65f)) end++;
        if (end === i + 1) continue;
        const source = text.slice(base.index, logicalGlyphs[end]?.index ?? stop);
        const cluster = {text: [...source].filter(char => !control(char.codePointAt(0)!)).join("")};
        const consumed = new Map<string, number>();
        for (let j = i; j < end; j++) {
          const glyph = logicalGlyphs[j]!;
          glyph.cluster = cluster;
          // Ligature components need not be adjacent; composed marks can
          // carry their code points in a different order from the source.
          let first = source.length;
          for (const char of glyph.unicode) {
            const offset = source.indexOf(char, consumed.get(char) ?? 0);
            first = Math.min(first, offset);
            consumed.set(char, offset + char.length);
          }
          glyph.index = base.index + first;
        }
        i = end - 1;
      }
      const tracking = docxFitSpacing(style?.characterSpacing, size);
      // Apply fixed kerning to shaped glyphs, preserving required ligatures and marks.
      // Writer omits the final RTL gap and offsets contracted RTL text from
      // its left edge. Negative gaps do not cross a script boundary.
      // An embedded LTR portion returning to RTL also omits its final positive
      // gap and reserves the contracted edge before the next RTL portion.
      let inset = level % 2 && glyphs.length ? -Math.min(0, tracking) : 0;
      let shift = inset;
      for (let i = 0; i < glyphs.length; i++) {
        const glyph = glyphs[i]!;
        glyph.x += shift;
        if (!glyph.advance) continue;
        const next = glyphs[i + 1];
        const gap = next
          ? tracking < 0 && (selected[glyph.index]!.complexScript !== selected[next.index]!.complexScript
            || glyph.unicode === "\u00a0" || next.unicode === "\u00a0") ? 0 : tracking
          : level % 2 ? 0 : stop < end && embedding.levels[stop] === level - 1 ? -Math.min(0, tracking) : Math.max(0, tracking);
        glyph.advance += gap + inset;
        inset = 0;
        shift += gap;
      }
      x += shift;
      // The final pair belongs to this run even when the following run resets
      // kerning. Cross physical fonts only for ordinary Western pairs; retain
      // script, field and transformed-run boundaries. The preceding font owns
      // the adjustment in both wrapping advances and the painted line.
      const next = selected[stop], last = glyphs.at(-1);
      if (last && stop < end && !(level % 2) && embedding.levels[stop] === level
          && next?.font && (next.font === font || size === next.size
            && [stop - 1, stop].every(index => {
              const item = selected[index]!, properties = item.style, char = text[index]!;
              return !item.complexScript && !item.skew && !item.baselineRise
                && (char === " " || char >= "A" && char <= "Z" || char >= "a" && char <= "z")
                && !properties?.documentField && !properties?.pageField && !properties?.footnoteReference && !properties?.noteLabel
                && !properties?.rotation && !properties?.combine && !properties?.ruby
                && !properties?.smallCaps && !properties?.verticalAlign;
            })) && !"\t\r\n".includes(text[stop]!)
          && continuesRunKerning(style, next.style)) {
        const adjustment = fontPairKerning(engine, Array.from(last.unicode).at(-1)!, String.fromCodePoint(text.codePointAt(stop)!)) * engine.unitsPerEm * widthScale;
        last.advance += adjustment; x += adjustment;
      }
      // Plain horizontal runs paint on Writer's 8640-DPI layout grid with
      // signed integer PDF adjustments. Keep fitting advances and run width
      // untouched. Resolved tabs split portions; automatic kerning is already
      // included in the adjacent layout positions used by the signed TJ stage.
      let roundedWidth = false;
      const ordinary = !hasTabs && !style?.autoKerning;
      const arabicFootnote = roundFootnotePortions && direction === "ltr" && level === 1 && ordinary
        && !skew && !baselineRise && !style?.smallCaps && !style?.verticalAlign && !style?.border
        && [...value].every(char => char >= "ء" && char <= "ي");
      const bodyPaint = !ordinary && uniformMixedScript && !skew && !latinMarks
        && !style?.smallCaps && !style?.verticalAlign && !baselineRise && !style?.border
        && [...value].every(char => char >= " " && (level % 2 || char <= "~"));
      const latinLigaturePaint = (roundRtlWidths || hasNoteLabel) && direction === "ltr" && level === 0
        && !hasTabs && !hasComplexScript && !skew && !baselineRise
        && (!style?.smallCaps || notePaint) && !style?.verticalAlign && !style?.border
        // A newly admitted RTF line also retains its plain portions' existing
        // signed device advances, independently of tracking suppression.
        // Use restored source spelling: cached fi/ffi outlines may have been
        // first requested by a single authored presentation character.
        && (notePaint || glyphs.some(glyph => glyph.unicode.length > 1) || shapeLigatures && style?.rtfNoLigatures !== undefined)
        && [...value].every(char => char >= " " && char <= "~");
      if ((ordinary || bodyPaint || latinLigaturePaint) && !tracking && !style?.rotation && !style?.combine && !style?.ruby
          && (style?.horizontalScale ?? 100) === 100
          && (arabicFootnote || latinLigaturePaint || shaped.glyphs.every(glyph => glyph.codePoints.length === 1))
          && shaped.positions.every(position => position.xAdvance > 0 && !position.xOffset && !position.yOffset)) {
        // Writer's SpaceDistribution copies a ligature's cumulative advance to
        // its remaining characters through KernArray::get/set (whole twips).
        // Reapply those logical advances as GenericSalLayout does for RTL:
        // the width adjustment belongs to the LEFT of each shaped glyph.
        // Keep glyph/cluster identities and fitting advances unchanged.
        let notePositions: number[] | undefined;
        if (arabicFootnote) {
          notePositions = [];
          let cumulative = 0, previous = 0;
          for (let i = glyphs.length - 1; i >= 0; i--) {
            const glyph = glyphs[i]!;
            cumulative += glyph.advance;
            const subunits = Math.round(cumulative * 120);
            const endpoint = glyph.unicode.length > 1 ? Math.round(subunits / 6) / 20 : subunits / 120;
            notePositions[i] = endpoint - previous;
            previous = endpoint;
          }
          let position = 0;
          for (let i = 0; i < glyphs.length; i++) {
            position += notePositions[i]!;
            notePositions[i] = position - glyphs[i]!.advance;
          }
        }
        // Retain this ordinary Arabic run's shaped visual sequence separately
        // from source ownership. Qualified note ligatures also paint visually;
        // marks and transformed runs keep their existing order.
        if (ordinary && level % 2 && !skew && (notePositions || shaped.glyphs.every(glyph => glyph.codePoints.length === 1))
            && [...value].some(char => char.codePointAt(0)! >= 0x620 && char.codePointAt(0)! <= 0x64a)
            && [...value].every(char => char === " " || char.codePointAt(0)! >= 0x620 && char.codePointAt(0)! <= 0x64a)) {
          for (const [i, glyph] of glyphs.entries()) glyph.paintIndex = logicalGlyphs[i]!.index;
        }
        // Writer rounds the portion width to twips, but its RTL DrawOffset
        // truncates the negative width to integer 720-DPI pixels. This is a
        // body paint correction, independent of the direction pixel above;
        // keep the raw width here, before any completed layout-width rounding.
        if (level % 2 && !style?.border) {
          const origin = Math.round(x * 20) / 20 - Math.floor(x * 10) / 10;
          const offset = notePositions
            ? Math.round((bidiOriginOffset + origin + notePositions[0]!) * 20) / 20
            : bidiOriginOffset + origin;
          for (const glyph of glyphs) {
            if (notePositions) glyph.notePaintOffset = offset;
            else glyph.bidiOriginOffset = offset;
          }
        }
        // Writer takes the final cumulative KernArray entry as the portion
        // width (fntcache.cxx), then advances the bidi portion by that rounded
        // logical width (pormulti.cxx). Qualify horizontal DOCX body boundaries;
        // the raw width above still owns RTL origin and relative glyph paint.
        roundedWidth = roundRtlWidths && direction === "ltr" && level === 1 && uniformMixedScript
          && !skew && !style?.smallCaps && !style?.verticalAlign && !baselineRise && !style?.border
          && stop < text.length && embedding.levels[stop] === 0 && text[stop]! <= "~"
          && bidi.getBidiCharTypeName(text[stop]!) === "L"
          && [...value].every(char => char >= "א" && char <= "ת");
        // Apply signed adjustments to every qualified portion, including RTL.
        let previousLayout = notePositions?.[0] ?? glyphs[0]?.x ?? 0;
        let painted = glyphs[0]?.x ?? 0, colorOrigin = 0, colorPaint = 0;
        for (let i = 1; i < glyphs.length; i++) {
          const glyph = glyphs[i]!;
          if (colorLigatures && glyph.style?.color !== glyphs[i - 1]!.style?.color) {
            // Color changes inside a cluster take effect at its endpoint. The
            // next paint span starts on a twip; fitting keeps the raw endpoint.
            colorPaint += Math.round((glyph.x - colorOrigin) * 20) / 20;
            colorOrigin = glyph.x; previousLayout = 0;
            painted = colorPaint;
            glyph.x = painted;
            continue;
          }
          const localX = glyph.x - colorOrigin;
          // SpaceDistribution copies a ligature's cumulative endpoint through
          // whole-twip KernArray entries. The next glyph starts there, while
          // later endpoints retain their original layout-grid positions.
          const layout = notePositions?.[i] ?? (latinLigaturePaint
            ? (glyphs[i - 1]!.unicode.length > 1 ? Math.round(Math.round(localX * 120) / 6) / 20 : Math.round(localX * 120) / 120)
            : glyph.x);
          // Use the original hmtx width, independently of parsed metric overrides.
          const nativeWidth = Math.trunc(shaped.glyphs[i - 1]!.advanceWidth * 1000 / engine.unitsPerEm);
          const advance = notePositions ? layout - previousLayout
            : (Math.round(layout * 120) - Math.round(previousLayout * 120)) / 120;
          const adjustment = Math.trunc(nativeWidth - advance * 1000 / size + 0.5);
          painted += (nativeWidth - adjustment) * size / 1000;
          // Newly qualified portions retain layout X for anchors and shared
          // non-DOCX hosts. Only the DOCX body/story painters consume this delta.
          if (notePositions) glyph.notePaintOffset! += painted - glyph.x;
          else if (bodyPaint) glyph.bodyPaintOffset = painted - layout;
          else glyph.x = painted;
          previousLayout = layout;
        }
        if (colorLigatures) {
          // Consecutive admitted portions advance by completed color spans,
          // while line fitting retains their original unrounded widths.
          for (const glyph of glyphs) glyph.x += colorOffset;
          colorOffset += colorPaint + Math.round((x - colorOrigin) * 20) / 20 - x;
        }
      }
      // Completed Arabic/Latin portions each round to twips before the next
      // bidi transition. Rounding their sum instead accumulates a twip per
      // repeat (32.2734375 + 24.673828125 -> 56.95, versus 32.25 + 24.65).
      // This is independent of the one-codepoint paint guard: lam-alef keeps
      // its shaped glyph, raw advance, origin and extraction ownership.
      if (arabicRtl && !style?.italicCs && !style?.autoKerning && !tracking && !skew && !latinMarks
          && !style?.smallCaps && !style?.verticalAlign && !baselineRise && !style?.border
          && !style?.rotation && !style?.combine && !style?.ruby && (style?.horizontalScale ?? 100) === 100
          && stop < text.length && (level === 1 && embedding.levels[stop] === 2
            || level === 2 && embedding.levels[stop] === 1)
          && shaped.positions.every(position => position.xAdvance > 0 && !position.xOffset && !position.yOffset)) roundedWidth = true;
      if (style?.rotation && glyphs.length) {
        const metrics = docxRotationMetrics(x, {...style, size});
        const rotation = (direction === "rtl" ? -1 : 1) * (style.rotation === 270 ? -1 : 1);
        for (const glyph of glyphs) {
          const along = glyph.x, above = glyph.y;
          glyph.rotation = rotation; glyph.rotationMetrics = metrics;
          glyph.x = rotation === 1 ? metrics.fontAscent - above : metrics.width - metrics.fontAscent + above;
          glyph.y = rotation === 1 ? along - metrics.descent : metrics.ascent - along;
        }
        x = metrics.width;
      }
      let box: DocxShapedBorder | undefined;
      const border = style?.border;
      if (border && (!border.style || border.style === "double" || border.style === "dotted" || border.style === "dashed") && glyphs.length) {
        // RTL portions own both edges. LTR portions join matching logical
        // neighbors, including the separate complex-script trailing space.
        const joinLeft = !(level % 2) && start > first && sameRunBorder(border, selected[start - 1]?.style?.border);
        const joinRight = !(level % 2) && stop < end && sameRunBorder(border, selected[stop]?.style?.border);
        const clearance = border.width + border.space;
        const left = joinLeft ? 0 : clearance, right = joinRight ? 0 : clearance;
        const ascent = docxParagraphAscent(size, false, false, undefined, font);
        // The final positive kern advances following text, not this border.
        box = {border, left: 0, right: x + left + right - (!joinRight && !(level % 2) && !style?.rotation && (stop === end || embedding.levels[stop] !== level - 1) ? Math.max(0, tracking) : 0),
          top: ascent + clearance, bottom: ascent - docxFontHeight(size, false, false, undefined, font) - clearance,
          joinLeft, joinRight};
        // Writer offsets the RTL paint origin by the reserved portion edges
        // before applying its left border distance (SwTextPaintInfo::DrawText).
        for (const glyph of glyphs) glyph.x += level % 2 ? left + 2 * right : left;
        glyphs[0]!.advance += left;
        glyphs[glyphs.length - 1]!.advance += right;
        x += left + right;
      }
      // Footnotes advance completed formatting/script portions in twips
      // (fntcache.cxx GetTextSize, pormulti.cxx PaintMultiPortion). Round each
      // boundary, including the CTL blank after Hebrew, without rounding the
      // glyph advances used for PDF paint. Generated labels also complete when
      // kerning selects the shaper; other transformed portions keep their metrics.
      roundedWidth ||= notePaint && direction === "ltr" && !hasComplexScript && !hasTabs
        && !tracking && !skew && !baselineRise && !style?.rotation && !style?.combine && !style?.ruby
        && !style?.verticalAlign && !border && (style?.horizontalScale ?? 100) === 100
        && [...value].every(char => char >= " " && char <= "~");
      roundedWidth ||= roundFootnotePortions && direction === "ltr"
        && !tracking && !style?.rotation && !style?.combine && !style?.ruby && !style?.verticalAlign && !border
        && (style?.horizontalScale ?? 100) === 100
        && (!!style?.noteLabel || hasComplexScript && !style?.autoKerning && !skew && !latinMarks && !baselineRise && !style?.smallCaps
          && (arabicFootnote || shaped.glyphs.every(glyph => glyph.codePoints.length === 1))
          && shaped.positions.every(position => position.xAdvance > 0 && !position.xOffset && !position.yOffset));
      // Ruby's inner text portions and the outer portions it terminates are
      // measured in whole twips before CalcSize compares the two row widths.
      // Keep glyph advances precise; charge rounding only at portion boundaries.
      roundedWidth ||= !!style?.ruby || !!selected[start - 1]?.style?.ruby || !!selected[stop]?.style?.ruby;
      const width = roundedWidth ? Math.round(x * 20) / 20 : x;
      // Guess uses GetTextBreak's precise advance near a short row's boundary;
      // the GetTextSize shortcut for wider text uses the rounded portion width.
      const rubyFitWidth = style?.ruby ? Math.max(width, width * 2 > (stop - start) * docxFontHeight(size, false, false, undefined, font) ? width : x) : undefined;
      runs.push({first: start, end: stop, glyphs, width, roundedWidth, ...(rubyFitWidth === undefined ? {} : {rubyFitWidth}), ...(box ? {border: box} : {})});
      start = stop;
    }
    for (let i = 0; i < runs.length; i++) {
      const first = runs[i]!;
      if (!selected[first.first]?.style?.combine || !first.glyphs.length || "\n\r\t".includes(text[first.first]!)) continue;
      const bracketKind = selected[first.first]!.style?.combineBrackets ?? "none";
      let end = i + 1, width = first.width;
      const glyphs = [...first.glyphs];
      while (end < runs.length && (selected[runs[end]!.first]?.style?.combineBrackets ?? "none") === bracketKind && selected[runs[end]!.first]?.style?.combine && runs[end]!.glyphs.length && !"\n\r\t".includes(text[runs[end]!.first]!)) {
        const next = runs[end++]!;
        for (const glyph of next.glyphs) glyphs.push({...glyph, x: glyph.x + width});
        width += next.width;
      }
      // Writer minimizes the wider row at word boundaries. Adjacent source
      // runs remain one portion, retaining each glyph's own font and paint.
      let split = glyphs.length, rowEnd = width, secondStart = width;
      const fullWidth = width;
      for (let j = 1; j < glyphs.length - 1; j++) {
        if (glyphs[j]!.unicode !== " ") continue;
        let next = j + 1;
        while (next < glyphs.length && glyphs[next]!.unicode === " ") next++;
        if (next === glyphs.length) break;
        const left = glyphs[j]!.x, right = fullWidth - glyphs[next]!.x;
        if (Math.max(left, right) <= width) {
          split = next; rowEnd = left; secondStart = glyphs[next]!.x; width = Math.max(left, right);
        }
        j = next - 1;
      }
      const ascents = [0, 0], heights = [0, 0];
      for (const [j, glyph] of glyphs.entries()) {
        const row = j < split ? 0 : 1;
        ascents[row] = Math.max(ascents[row]!, docxParagraphAscent(glyph.size, false, false, undefined, glyph.font));
        heights[row] = Math.max(heights[row]!, docxFontHeight(glyph.size, false, false, undefined, glyph.font));
      }
      // Writer initializes an empty second row at the portion's end, using
      // that boundary's font at 50%, even when it belongs to the following run.
      if (split === glyphs.length) {
        // At paragraph end the invisible mark supplies the font, independently
        // of the last visible run and any empty runs that follow it.
        const boundary = selected[runs[end - 1]!.end];
        const size = boundary ? boundary.style?.combine ? boundary.size : boundary.size / 2 : (paragraphFont?.size ?? (heading ? 18 : 11)) / 2;
        ascents[1] = docxParagraphAscent(size, paragraphFont?.bold, paragraphFont?.italic, paragraphFont?.fontFamily, boundary?.font);
        heights[1] = docxFontHeight(size, paragraphFont?.bold, paragraphFont?.italic, paragraphFont?.fontFamily, boundary?.font);
      }
      const combineMetrics = {ascent: ascents[0]! + ascents[1]!, descent: heights[0]! + heights[1]! - ascents[0]! - ascents[1]!};
      for (const [j, glyph] of glyphs.entries()) {
        glyph.combineMetrics = combineMetrics;
        glyph.y += ascents[1]! - (j >= split ? heights[0]! : 0);
        if (j >= split) glyph.x -= secondStart;
      }
      // Break blanks remain in ActualText, without a visible glyph on either row.
      for (let j = split - 1; j >= 0 && glyphs[j]!.x >= rowEnd && glyphs[j]!.unicode === " "; j--) glyphs.splice(j, 1);
      const brackets = docxCombineBrackets[bracketKind];
      if (brackets) {
        const outer = selected[first.first]!, font = outer.font!, style = outer.style;
        // Generated punctuation uses the outer font size even when the first
        // source letter was reduced for small caps.
        const size = docxScript((outer.complexScript ? style?.sizeCs : undefined) ?? style?.size ?? (heading ? 18 : 11),
          style?.verticalAlign, style?.bold ?? heading, !!style?.italic, style?.fontFamily).size;
        const scale = size * (outer.style?.horizontalScale ?? 100) / 100 / font.unitsPerEm;
        const [open, close] = [...brackets].map(unicode => {
          const id = font.getGlyphId(unicode.codePointAt(0)!);
          return {font, id, unicode, size, style: outer.style, skew: outer.skew, index: first.first,
            x: 0, y: 0, actualText: unicode, advance: font.getAdvanceWidthUnits(id) * scale, combineMetrics};
        });
        const ascent = docxParagraphAscent(size, false, false, undefined, font);
        const height = docxFontHeight(size, false, false, undefined, font);
        // Writer pads the first inner row by half the bracket's excess height
        // in whole twips, then paints both rows from the expanded outer ascent.
        const padding = Math.max(0, Math.floor(Math.round((height - heights[0]! - heights[1]!) * 20) / 2)) / 20;
        const rise = Math.max(0, ascent - combineMetrics.ascent) - padding;
        for (const glyph of glyphs) { glyph.x += open!.advance; glyph.y += rise; }
        close!.x = open!.advance + width;
        close!.index = runs[end - 1]!.end - 1;
        width += open!.advance + close!.advance;
        glyphs.unshift(open!); glyphs.push(close!);
        combineMetrics.ascent = Math.max(combineMetrics.ascent, ascent);
        combineMetrics.descent = Math.max(heights[0]! + heights[1]!, height) - combineMetrics.ascent;
      }
      const last = runs[end - 1]!;
      for (let j = first.first; j < last.end; j++) selected[j]!.combineMetrics = combineMetrics;
      runs.splice(i, end - i, {...first, end: last.end, glyphs, width});
    }
    for (let i = 0; i < runs.length; i++) {
      const first = runs[i]!, ruby = selected[first.first]?.style?.ruby;
      if (!ruby) continue;
      let end = i;
      const rows: {glyphs: DocxShapedGlyph<T>[]; width: number; fitWidth: number; ascent: number; descent: number}[] = [
        {glyphs: [], width: 0, fitWidth: 0, ascent: 0, descent: 0}, {glyphs: [], width: 0, fitWidth: 0, ascent: 0, descent: 0}
      ];
      const glyphs: DocxShapedGlyph<T>[] = [];
      while (end < runs.length && selected[runs[end]!.first]?.style?.ruby?.id === ruby.id) {
        const run = runs[end++]!, row = rows[selected[run.first]!.style!.ruby!.annotation ? 0 : 1]!;
        for (const glyph of run.glyphs) {
          glyph.x += row.width;
          const ascent = docxParagraphAscent(glyph.size, false, false, undefined, glyph.font);
          row.ascent = Math.max(row.ascent, ascent);
          row.descent = Math.max(row.descent, docxFontHeight(glyph.size, false, false, undefined, glyph.font) - ascent);
          row.glyphs.push(glyph); glyphs.push(glyph);
        }
        row.fitWidth = Math.max(row.fitWidth, row.width + (run.rubyFitWidth ?? run.width));
        row.width += run.width;
      }
      const annotation = rows[0]!, base = rows[1]!;
      // Writer stacks the complete font bands. hpsRaise is an interchange hint,
      // not a superscript offset: the annotation descender clears the base ascent.
      const rise = base.ascent + annotation.descent;
      // Proportional leading scales the base font band, leaving annotation reserve intact.
      const rubyMetrics = {ascent: base.ascent + annotation.ascent + annotation.descent, descent: base.descent, textHeight: base.ascent + base.descent};
      const width = Math.max(annotation.width, base.width);
      for (const [index, row] of rows.entries()) {
        const difference = Math.max(0, width - row.width);
        const alignment = direction === "rtl" ? ruby.alignment === "left" ? "right" : ruby.alignment === "right" ? "left" : ruby.alignment : ruby.alignment;
        const distributed = alignment === "distributeSpace" || alignment === "distributeLetter";
        const slots = row.glyphs.length - (alignment === "distributeLetter" ? 1 : 0);
        const spacing = distributed && slots > 0 ? Math.floor(difference * 20 / slots) / 20 : 0;
        const left = alignment === "left" ? 0 : alignment === "right" ? difference
          : (difference - spacing * Math.max(0, row.glyphs.length - 1)) / 2;
        for (const [j, glyph] of row.glyphs.entries()) {
          glyph.x += left + j * spacing;
          glyph.y += index === 0 ? rise : 0;
          glyph.rubyMetrics = rubyMetrics;
        }
      }
      const last = runs[end - 1]!;
      for (let j = first.first; j < last.end; j++) selected[j]!.rubyMetrics = rubyMetrics;
      runs.splice(i, end - i, {...first, end: last.end, glyphs, width, rubyFitWidth: Math.max(width, annotation.fitWidth, base.fitWidth)});
    }
    // Tab positions already include stop alignment and following-span width.
    // Keep their advances in logical order; bidi reorders these empty portions
    // along with text so RTL paragraphs measure from the right edge.
    if (tabs) {
      let position = 0;
      for (const run of runs) {
        const tab = tabs.get(byteOffsets[run.first]!);
        if (tab !== undefined) run.width = Math.max(0, tab - position);
        position += run.width;
      }
    }
    return runs;
  };
  const widths = new Map<number, number>();
  let textAscent = 0, textDescent = 0, mathAscent = 0, mathDescent = 0;
  for (const run of shape(0, text.length)) {
    if (run.image || run.math || run.checkbox) widths.set(byteOffsets[run.first]!, run.width);
    // Writer first positions an inline object against the preceding portions.
    // Its initial extents remain in the line when later text realigns it
    // (SwLineLayout::CalcLine / MaxAscentDescent).
    if (run.math && mathAscent) {
      const rise = docxMathRise(run.math, mathAscent, mathDescent);
      mathAscent = Math.max(mathAscent, run.math.ascent * docxMathSize + rise);
      mathDescent = Math.max(mathDescent, run.math.descent * docxMathSize - rise);
    }
    const glyph = run.glyphs[0];
    if (glyph) {
      const ascent = glyph.rubyMetrics?.ascent ?? glyph.combineMetrics?.ascent ?? docxParagraphAscent(glyph.size, false, false, undefined, glyph.font);
      textAscent = Math.max(textAscent, ascent);
      textDescent = Math.max(textDescent, glyph.rubyMetrics?.descent ?? glyph.combineMetrics?.descent ?? docxFontHeight(glyph.size, false, false, undefined, glyph.font) - ascent);
      mathAscent = Math.max(mathAscent, textAscent);
      mathDescent = Math.max(mathDescent, textDescent);
    }
    if (glyph?.rotationMetrics) for (let index = run.first; index < run.end; index++) selected[index]!.rotationMetrics = glyph.rotationMetrics;
    if (glyph?.style?.ruby || glyph?.style?.combine || glyph?.style?.rotation) {
      const first = byteOffsets[run.first]!, end = byteOffsets[run.end]!;
      const extra = (run.rubyFitWidth ?? run.width) - run.width;
      widths.set(first, (widths.get(first) ?? 0) + run.width + extra);
      // The candidate ruby must fit at precise width. Once another portion
      // follows, only its completed twip width advances that next portion.
      // Cancel the extra at that boundary, so it never accumulates per word.
      if (extra) widths.set(end, (widths.get(end) ?? 0) - extra);
      continue;
    }
    for (const glyph of run.glyphs) widths.set(byteOffsets[glyph.index]!, (widths.get(byteOffsets[glyph.index]!) ?? 0) + glyph.advance);
    if (run.roundedWidth) {
      // Charge the boundary delta once, at the logical end, never per glyph.
      const offset = byteOffsets[run.end - 1]!;
      widths.set(offset, (widths.get(offset) ?? 0) + run.width - run.glyphs.reduce((width, glyph) => width + glyph.advance, 0));
    }
  }
  return {
    textAscent, textDescent, mathAscent, mathDescent,
    fontAt(byte: number) { return selected[indices.get(byte)!]; },
    widthAt(byte: number) { return widths.get(byte) ?? 0; },
    line(startByte: number, endByte: number, availableWidth = Infinity, tabs?: ReadonlyMap<number, number>, spacing = 0) {
      const first = indices.get(startByte)!, logicalEnd = indices.get(endByte)!;
      let end = logicalEnd;
      const paintWrap = notePaint || logicalEnd > first && (selected[logicalEnd - 1]?.style?.horizontalScale ?? 100) !== 100;
      // A wrapped RTL run carries its trailing space on the visual left.
      // Keep only the extent that fits, though the breaker omits separator text.
      while (text[end] === " " && (embedding.levels[end]! % 2 || paintWrap && !spacing)) end++;
      // Paint note and scaled-run wrap blanks without charging alignment or fitting.
      const noteWidth = paintWrap && end > logicalEnd ? shape(first, logicalEnd, tabs).reduce((sum, run) => sum + run.width, 0) : undefined;
      let runs = shape(first, end, tabs);
      if (end > logicalEnd && runs.reduce((width, run) => width + run.width, 0) > availableWidth) {
        // Search shaped extents so tracking and run-border edges participate in
        // the fit. Binary search bounds work even for long whitespace runs.
        let low = logicalEnd, high = end;
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          const width = shape(first, middle, tabs).reduce((sum, run) => sum + run.width, 0);
          if (width <= availableWidth) low = middle;
          else high = middle - 1;
        }
        end = low;
        runs = shape(first, end, tabs);
      }
      const membership = new Map<number, typeof runs[number]>();
      for (const run of runs) for (let i = run.first; i < run.end; i++) membership.set(i, run);
      const seen = new Set<typeof runs[number]>(), glyphs: (DocxShapedGlyph<T> & {sourceOffset: number})[] = [];
      let width = 0;
      const borders: DocxShapedBorder[] = [];
      const tabPortions: DocxShapedTab<T>[] = [];
      const images: {image: NonNullable<T["image"]>; x: number; index: number; advance: number}[] = [];
      const checkboxes: {checked: boolean; size: number; style: T; x: number; index: number; advance: number}[] = [];
      const equations: {math: NonNullable<T["math"]>; x: number; index: number; advance: number}[] = [];
      const order = Array.from({length: end - first}, (_, i) => first + i);
      for (const [a, b] of bidi.getReorderSegments(bidiText, embedding, first, end - 1)) {
        for (let i = a!, j = b!; i < j; i++, j--) [order[i - first], order[j - first]] = [order[j - first]!, order[i - first]!];
      }
      for (const index of order) {
        const run = membership.get(index)!;
        if (seen.has(run)) continue;
        seen.add(run);
        for (const glyph of run.glyphs) if (glyph.index < (paintWrap ? end : logicalEnd)) glyphs.push({...glyph, sourceOffset: byteOffsets[glyph.index]!, x: glyph.x + width});
        if (run.checkbox) checkboxes.push({...run.checkbox, x: width, index: run.first, advance: run.width});
        if (run.math) equations.push({math: run.math, x: width, index: run.first, advance: run.width});
        if (run.image) {
          const {style, size} = selected[run.first]!;
          // Writer paints RTL inline objects before the run-edge tracking gap.
          // This changes the object origin, not its advance or neighboring text.
          const tracking = embedding.levels[run.first]! % 2 ? docxFitSpacing(style?.characterSpacing, size) : 0;
          images.push({image: run.image, x: width - tracking, index: run.first, advance: run.width});
        }
        if (tabs?.has(byteOffsets[run.first]!) && run.width > 0) {
          const {font, style, size} = selected[run.first]!;
          if (font) tabPortions.push({font, style, size, x: width, advance: run.width});
        }
        if (run.border) {
          const box = {...run.border, left: run.border.left + width, right: run.border.right + width}, previous = borders.at(-1);
          if (box.border.style === "double" && previous?.joinRight && box.joinLeft && sameRunBorder(previous.border, box.border)
            && previous.right === box.left && previous.top === box.top && previous.bottom === box.bottom) {
            previous.right = box.right; previous.joinRight = box.joinRight;
          } else borders.push(box);
        }
        width += run.width;
      }
      // CalcLine enlarges a note's number portion with the font restored after
      // a terminal multiportion. Its full-size band is independent of the empty
      // second row's paragraph-mark font. Apply it only on the label's line.
      const terminal = logicalEnd === text.length ? selected[logicalEnd - 1] : undefined;
      if (terminal?.style?.combine) for (const glyph of glyphs) if (glyph.style?.noteLabel) {
        const ascent = docxParagraphAscent(glyph.size, false, false, undefined, glyph.font);
        const restoredAscent = docxParagraphAscent(terminal.size * 2, false, false, undefined, terminal.font);
        glyph.combineMetrics = {
          ascent: Math.max(ascent, restoredAscent),
          descent: Math.max(docxFontHeight(glyph.size, false, false, undefined, glyph.font) - ascent,
            docxFontHeight(terminal.size * 2, false, false, undefined, terminal.font) - restoredAscent)
        };
      }
      // Keep source ownership in logical order. Body painters separately consume
      // the visual paint indices of ordinary joining Arabic runs.
      glyphs.sort((a, b) => a.index - b.index);
      // Match the text that shaping actually consumed: omitted bidi controls do
      // not belong to adjacent glyphs. Keep mirrored punctuation and clusters
      // local; redundant ActualText makes PDFium reorder logical Arabic again.
      const sourceGlyphs = glyphs.filter(glyph => glyph.actualText === undefined);
      for (let i = 0; i < sourceGlyphs.length; i++) {
        const glyph = sourceGlyphs[i]!;
        if (glyph.cluster) continue;
        const source = [...text.slice(i ? glyph.index : first, sourceGlyphs[i + 1]?.index ?? (paintWrap ? end : logicalEnd))]
          .filter(char => char !== "\ufffc" && !control(char.codePointAt(0)!)).join("");
        const logical = tabs ? source.replaceAll("\t", "") : source;
        if (logical !== glyph.unicode) glyph.actualText = logical;
      }
      if (spacing) {
        signal.throwIfAborted();
        // Stretch the already shaped blanks, leaving pair advances and fitting
        // untouched. A kerned following glyph can precede the blank's advance
        // edge; count blanks by their origins so that glyph still moves.
        // All painted geometry shares the same visual-space map.
        const edges = glyphs.filter(glyph => glyph.unicode === " ").map(glyph => glyph.x).sort((a, b) => a - b);
        // CalcNewBlock divides the integer glue remaining after each shaped
        // portion is rounded to twips. Round the budget before dividing so
        // exact whole-twip allocations do not lose a twip to floating point.
        const rounding = runs.reduce((sum, run) => sum + run.width - Math.round(run.width * 20) / 20, 0);
        spacing = edges.length ? Math.floor(Math.round((spacing * edges.length + rounding) * 20) / edges.length) / 20 : 0;
        const expansion = (x: number) => {
          let low = 0, high = edges.length;
          while (low < high) {
            const middle = (low + high) >>> 1;
            if (edges[middle]! < x - 1e-9) low = middle + 1;
            else high = middle;
          }
          return low * spacing;
        };
        for (const glyph of glyphs) {
          signal.throwIfAborted();
          glyph.x += expansion(glyph.x);
          if (glyph.unicode === " ") { glyph.advance += spacing; glyph.spaceExpansion = spacing; }
        }
        for (const object of [...images, ...equations, ...checkboxes]) object.x += expansion(object.x);
        for (const border of borders) {
          border.left += expansion(border.left); border.right += expansion(border.right);
        }
        width += edges.length * spacing;
      }
      // Ordinary Latin footnotes use the same cumulative device/PDF rounding
      // as body kerning. Keep this paint delta separate from layout, note-label
      // advances and bidi origins; decorations still use the original geometry.
      if (roundFootnotePortions && direction === "ltr" && !tabPortions.length
          && glyphs.every(glyph => glyph.unicode.length === 1 && glyph.unicode >= " " && glyph.unicode <= "~"
            && !glyph.cluster && !glyph.bidiOriginOffset && !glyph.spaceExpansion)) {
        let tracked: ReturnType<typeof docxTrackedGlyphs> | undefined, origin = 0, painted = 0;
        for (const [index, glyph] of glyphs.entries()) {
          signal.throwIfAborted();
          const style = glyph.style, previous = glyphs[index - 1];
          if (!style?.autoKerning || style.noteLabel || style.characterSpacing || style.verticalAlign || style.smallCaps
              || glyph.rotation || glyph.skew || glyph.y || (style.horizontalScale ?? 100) !== 100
              || !(style.fontFamily === "Arial" || style.fontFamily === "Times New Roman" || style.fontFamily === "Courier")) {
            tracked = undefined;
            continue;
          }
          if (!previous || !sameDocxRunProperties(previous.style, style) || previous.font !== glyph.font
              || previous.size !== glyph.size || Math.abs(previous.x + previous.advance - glyph.x) > 0.000001) tracked = undefined;
          const kern = tracked ? runKerning(previous!.unicode, glyph.unicode, !!style.bold, !!style.italic, style.fontFamily) * glyph.size : 0;
          if (!tracked) {
            tracked = docxTrackedGlyphs(glyph.size, !!style.bold, !!style.italic, style.fontFamily, 0);
            origin = glyph.x;
            painted = 0;
          } else painted += docxRunWidth(previous!.unicode, glyph.size, !!style.bold, !!style.italic, style.fontFamily, false, 0, true) + kern;
          glyph.kerningPaintOffset = origin + painted + tracked(glyph.unicode, kern) - glyph.x;
        }
      }
      const anchors = [...glyphs, ...images, ...equations, ...checkboxes].sort((a, b) => a.index - b.index);
      return {note: notePaint, text: text.slice(first, paintWrap ? end : logicalEnd).replaceAll("\ufffc", ""), glyphs, images, equations, checkboxes, borders, tabs: tabPortions, width: noteWidth ?? width,
        anchor(byte: number) {
          let previous: typeof anchors[number] | undefined;
          for (const glyph of anchors) {
            if (byteOffsets[glyph.index]! >= byte) break;
            previous = glyph;
          }
          const glyph = previous ?? anchors[0];
          if (!glyph) return 0;
          const rtl = embedding.levels[glyph.index]! % 2;
          return glyph.x + (previous ? rtl ? 0 : glyph.advance : rtl ? glyph.advance : 0);
        }
      };
    }
  };
}
