import {nextDocxTab, type DocxTabStop} from "./docx-tab-stops.js";
import {runKerning} from "./pptx-kerning.js";
import type {ParsedTrueTypeFont} from "@poe-code/pdf-ast";
import {docxEmphasisMetrics, docxFontHeight, docxParagraphAscent, docxPosition} from "./docx-font-height.js";
import {docxLineAdvance, type DocxLineSpacing} from "./docx-line-spacing.js";
import {docxFitSpacing, docxPortionTracking, sameDocxRunProperties} from "./docx-run-size.js";
import {docxEmbeddedFont, docxFitWidth} from "./docx-pdf-font.js";
import type {DocxDocumentField} from "./docx-body-fields.js";
import {sameRunBorder} from "./docx-run-border.js";
import type {DocxRunBorder} from "./docx-run-border.js";
import type {DocxFontFamily} from "./docx-run-font.js";

/** Greedy line spans; offsets may be UTF-8 bytes or UTF-16 units. No text is buffered. */
export class DocxCellLines {
  private position = 0;
  private start = 0;
  private end = 0;
  width = 0;
  private inkWidth = 0;
  private alignmentWidth = 0;
  private alignmentPortion = 0;
  private inkAlignmentWidth = 0;
  private beforeBreakAlignment = 0;
  private wordAlignmentWidth = 0;
  private wordAlignmentPortion = 0;
  private decimal: number | undefined;
  private number = false;
  private wordDecimal: number | undefined;
  private wordNumber = false;
  private tabbed = false;
  private automaticTab = false;
  private breakStart = 0;
  private breakEnd = 0;
  private breakWidth = 0;
  private beforeBreak = 0;
  private previousTracking = 0;
  private previousCharacter = "";
  private previousStyle: object | undefined;
  private portionWidth = 0;
  private portionFit = 0;
  private portionStart = 0;
  private breakPortionWidth = 0;
  private breakPortionFit = 0;
  private field: DocxDocumentField | undefined;
  private border: DocxRunBorder | undefined;
  private wordTracking = 0;
  private size = 0;
  private wordSize = 0;
  private beforeBreakSize = 0;
  private descent = 0;
  private wordDescent = 0;
  private beforeBreakDescent = 0;
  private emptyAscent = 0;
  private emptyDescent = 0;
  height = 0;
  paragraphAdvance = 0;
  constructor(public maximum: number, private readonly spacing?: DocxLineSpacing, private readonly paragraphFontHeight?: number, private firstLine = 0, private readonly emptyFont?: {ascent: number; height: number}, private readonly defaultTabStop?: number, private readonly tabStops: readonly DocxTabStop[] = [], private readonly paragraphFontSize?: number) {
    if (spacing && emptyFont) {
      this.emptyAscent = emptyFont.ascent;
      this.emptyDescent = emptyFont.height - emptyFont.ascent;
    }
    if (firstLine >= maximum) throw new Error("Unsupported DOCX paragraph indent: no text width");
  }
  private line(start: number, end: number, width: number, size: number, descent: number, alignmentWidth: number, manualBreak = false) {
    // A line containing only the composed tab uses the paragraph mark's
    // metrics after the authored portion underflows with the following word.
    if (this.automaticTab && start === end && this.emptyFont) {
      size = this.emptyFont.ascent;
      descent = this.emptyFont.height - size;
    }
    if (!size) {
      size = this.emptyAscent || (this.spacing ? docxParagraphAscent(10) : 10);
      descent = this.emptyAscent ? this.emptyDescent : this.spacing ? Math.round(docxFontHeight(10) * 20) / 20 - size : 0;
    }
    let left = this.firstLine;
    // DOCX cell layout supplies Word-compatible tabs; generic story/ODT lines
    // do not. Writer inserts an unpainted decimal tab for a sole decimal stop.
    // An authored tab finalizes this portion before searching for its own stop.
    const stop = this.tabStops.length === 1 ? this.tabStops[0] : undefined;
    if (this.defaultTabStop !== undefined && stop?.alignment === "decimal" && !this.tabbed && stop.position > left)
      left += Math.max(0, Math.min(stop.position - left - Math.min(this.decimal ?? width, width), this.maximum - left - width));
    if (this.defaultTabStop !== undefined && stop?.alignment === "decimal") alignmentWidth = NaN;
    this.decimal = undefined; this.number = this.tabbed = this.automaticTab = false;
    this.firstLine = 0;
    const advance = this.spacing ? docxLineAdvance(size + descent, this.spacing) : size * 1.5;
    // Writer's first paragraph line uses the paragraph style's proportional
    // leading; directly formatted runs still supply the occupied ascent/descent.
    // Nested rows use SwBorderAttrs::CalcLineSpacing: terminal cell leading
    // comes from the paragraph font size, independently of its physical face.
    const paragraphLeading = this.paragraphFontSize !== undefined && this.spacing?.rule === "auto"
      ? Math.trunc(this.paragraphFontSize * 20 * Math.max(0, Math.trunc(this.spacing.line * 100 / 240) - 100) * 1.15 / 100) / 20
      : this.paragraphFontHeight !== undefined ? docxLineAdvance(this.paragraphFontHeight, this.spacing) - Math.round(this.paragraphFontHeight * 20) / 20 : undefined;
    const leadingAdjustment = this.spacing?.rule === "auto" && paragraphLeading !== undefined
      ? advance - size - descent - paragraphLeading : 0;
    const ascent = this.spacing?.rule === "exact" ? advance * 4 / 5
      : size + (this.spacing?.rule === "atLeast" ? advance - size - descent : 0);
    // Subsequent baselines use the current line's run leading. Paragraph-font
    // leading stays in the occupied height, including after the final line.
    const top = this.height + (this.height ? leadingAdjustment : 0) + ascent - 10;
    this.height += advance - (this.height ? 0 : leadingAdjustment);
    // Following paragraphs use the last text line's leading; only the row's
    // terminal occupied height uses the paragraph-font adjustment.
    this.paragraphAdvance = this.height + leadingAdjustment;
    return {start, end, width, alignmentWidth, manualBreak, top, left, height: this.spacing ? advance - ascent + 10 - leadingAdjustment : 10 + Math.max(0, (size - 10) * 0.5)};
  }
  *add(character: string, length: number, advance: number, size?: number, bold = false, italic = false, family?: DocxFontFamily, imageHeight?: number, position?: number, tracking = 0, emphasis = 0, border?: DocxRunBorder, font?: ParsedTrueTypeFont, tabWidth = 0, tabDecimal = tabWidth, style?: {documentField?: DocxDocumentField | undefined; start?: number; length?: number; end?: number; characterSpacing?: number | undefined; autoKerning?: boolean | undefined; smallCaps?: boolean | undefined; rotation?: boolean | 270 | undefined; escapementSize?: number | undefined; horizontalScale?: number | undefined; math?: unknown; image?: unknown; pageField?: unknown}) {
    const lineBreak = character === "\n" || character === "\r";
    // A break without a run size keeps the preceding run's metrics, or the
    // paragraph mark's metrics when there has not been any text.
    const emptyBreak = lineBreak && size === undefined;
    size ??= 10;
    const field = style?.documentField;
    const named = field?.name === "sequence" && !field.formulaFromCache;
    const hardBlankBoundary = character === "\u00a0" || this.previousCharacter === "\u00a0";
    if (!sameDocxRunProperties(this.previousStyle, style) || hardBlankBoundary) {
      // Writer's hard blank owns a portion at every tracking sign. Negative
      // kern contracts within text portions, never across a hard blank.
      // Alignment completes each resolved portion in twips, independently of
      // the advances used to fit and paint the line. Equivalent XML runs do not
      // introduce a rounding boundary.
      this.alignmentWidth += Math.round(this.alignmentPortion * 20) / 20 - this.alignmentPortion;
      this.wordAlignmentWidth += Math.round(this.wordAlignmentPortion * 20) / 20 - this.wordAlignmentPortion;
      this.alignmentPortion = this.wordAlignmentPortion = 0;
    }
    if (!sameDocxRunProperties(this.previousStyle, style)) {
      if ((named || this.field?.name === "sequence" && !this.field.formulaFromCache) && Number.isFinite(this.portionFit)) {
        // Writer completes text and expanded fields in integral twips. Keep
        // glyph advances unchanged, but move the next portion by the fit width.
        const adjustment = Math.round(this.portionFit * 20 + 1e-9) / 20 - this.portionWidth;
        this.width += adjustment;
        if (this.end === this.position) this.inkWidth += adjustment;
        if (this.breakEnd === this.position) this.breakWidth += adjustment;
      }
      this.portionStart = this.position;
      this.portionFit = this.portionWidth = this.breakPortionFit = this.breakPortionWidth = 0;
    }
    this.field = field;
    // Story shapers supply authoritative advances without run metadata. Only
    // styled cell runs opt into the separate Western fit/alignment metrics.
    const measured = style !== undefined && !font && !style?.math && !style?.image && !style?.pageField && imageHeight === undefined && !border && !position
      && !style?.smallCaps && !style?.rotation && !style?.escapementSize
      && (style?.horizontalScale ?? 100) === 100 ? docxFitWidth(character, size, bold, italic, family) : NaN;
    // Field fitting retains its existing untracked contract. Ordinary tracked
    // text and hard blanks can align on the layout grid at every kern sign;
    // other specialized characters retain their separate portion/paint rules.
    const fit = tracking || style?.autoKerning ? NaN : measured;
    const kern = docxFitSpacing(style?.characterSpacing ?? tracking * 20, size);
    // Enabling automatic kerning does not change ordinary hmtx layout widths.
    // Word-compatible cells include unrounded pairs in their layout portions.
    const pair = Number.isFinite(measured) && style?.autoKerning && runKerning(this.previousCharacter, character, bold, italic, family);
    let alignmentAdvance = pair && this.defaultTabStop === undefined || kern && (character < " " || character > "~") && character !== "\u00a0" ? NaN : measured;
    if (Number.isFinite(alignmentAdvance) && family === "Courier") {
      // Courier paints through Standard 14, but Writer lays it out with the
      // bundled metric-compatible face's unrounded hmtx advances.
      const layout = docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", family);
      alignmentAdvance = layout.getAdvanceWidthUnits(layout.getGlyphId(character.codePointAt(0)!)) * size / layout.unitsPerEm;
    }
    const fieldEnd = style?.end ?? (style?.start ?? 0) + (style?.length ?? Infinity);
    if (named && this.position + length === fieldEnd && Number.isFinite(this.portionFit + fit))
      advance += Math.round((this.portionFit + fit) * 20 + 1e-9) / 20 - this.portionWidth - advance;
    const leadingPair = this.defaultTabStop !== undefined && style?.autoKerning && !font && !style.math && !style.image && !style.pageField
      && !style.smallCaps && !style.rotation && !style.escapementSize && sameDocxRunProperties(this.previousStyle, style)
      ? runKerning(this.previousCharacter, character, bold, italic, family) * size * (style.horizontalScale ?? 100) / 100 : 0;
    // A pair, like negative tracking, belongs only to the current line/portion.
    const leadingTracking = leadingPair + (tracking < 0 && tracking === this.previousTracking && sameDocxRunProperties(this.previousStyle, style) ? docxPortionTracking(this.previousCharacter, character, tracking) : 0);
    advance += Math.max(0, tracking) + leadingTracking;
    this.previousStyle = style;
    this.previousTracking = tracking;
    this.previousCharacter = character;
    const offset = this.spacing && imageHeight === undefined
      ? position !== undefined ? docxPosition(position, size, bold, italic, family) : emphasis ? docxEmphasisMetrics(emphasis, size, bold, italic, family) : undefined
      : undefined;
    let ascent = imageHeight ?? offset?.ascent ?? (this.spacing ? docxParagraphAscent(size, bold, italic, family, font) : size);
    let descent = offset?.descent ?? (imageHeight === undefined && this.spacing ? Math.round(docxFontHeight(size, bold, italic, family, font) * 20) / 20 - ascent : 0);
    const clearance = border ? border.width + border.space : 0;
    if (!sameRunBorder(this.border, border)) advance += 2 * clearance;
    this.border = border;
    ascent += clearance; descent += clearance;
    if (emptyBreak) {ascent = this.emptyAscent; descent = this.emptyDescent;}
    else {this.emptyAscent = ascent; this.emptyDescent = descent;}
    if (lineBreak) {
      if (!this.size) {this.size = ascent; this.descent = descent;}
      yield this.finish(true);
      this.position += length;
      this.start = this.end = this.breakEnd = this.position;
      this.portionFit = this.portionWidth = this.breakPortionFit = this.breakPortionWidth = 0;
      this.portionStart = this.position;
      this.previousTracking = this.wordTracking = 0;
      this.previousCharacter = "";
      this.border = undefined;
      this.wordDecimal = undefined; this.wordNumber = false;
      this.alignmentWidth = this.alignmentPortion = this.inkAlignmentWidth = this.wordAlignmentWidth = this.wordAlignmentPortion = 0;
      this.width = this.inkWidth = this.size = this.wordSize = this.descent = this.wordDescent = 0;
      return;
    }
    if (character === "\t" && this.defaultTabStop !== undefined) {
      // The automatic decimal portion exists even when the first source
      // character is a tab. Its empty field ends at the decimal stop, so the
      // authored tab searches beyond it. Retain that origin for painting.
      const stop = this.tabStops.length === 1 ? this.tabStops[0] : undefined;
      if (this.position === this.start && stop?.alignment === "decimal" && stop.position > this.firstLine) {
        this.firstLine = Math.min(stop.position, this.maximum);
        this.automaticTab = true;
      }
      advance = nextDocxTab(this.tabStops, this.firstLine + this.width, this.maximum, tabWidth, tabDecimal, this.defaultTabStop) - this.firstLine - this.width;
      this.portionFit = this.portionWidth = this.breakPortionFit = this.breakPortionWidth = 0;
      // Writer distributes glue around tab portions separately; a whole-line
      // offset is not the ordinary text alignment contract.
      alignmentAdvance = NaN;
      this.alignmentWidth += Math.round(this.alignmentPortion * 20) / 20 - this.alignmentPortion;
      this.alignmentPortion = 0;
      this.portionStart = this.position + length;
      this.previousTracking = 0; this.previousCharacter = "";
    }
    if (this.position === this.breakEnd) this.wordTracking = leadingTracking;
    const space = character === ' ' || character === '\t';
    if (space) {
      if (this.end === this.position) {this.breakStart = this.position; this.beforeBreak = this.inkWidth; this.beforeBreakAlignment = this.inkAlignmentWidth; this.beforeBreakSize = this.size; this.beforeBreakDescent = this.descent; this.wordSize = this.wordDescent = 0;}
      // A wrap trims the space from the painted span, but keeps its font metrics.
      this.beforeBreakSize = Math.max(this.beforeBreakSize, ascent);
      this.beforeBreakDescent = Math.max(this.beforeBreakDescent, descent);
      this.wordAlignmentWidth = this.wordAlignmentPortion = 0;
      this.breakEnd = this.position + length;
      this.breakWidth = this.width + advance;
    } else if ((this.end > this.start || this.breakEnd > this.start) && this.width + advance > this.maximum - this.firstLine) {
      if (this.breakEnd > this.start) {
        const carriedDecimal = this.automaticTab && this.breakStart === this.start && this.position > this.breakEnd;
        yield this.line(this.start, this.breakStart, this.beforeBreak, this.beforeBreakSize, this.beforeBreakDescent, this.beforeBreakAlignment);
        this.alignmentWidth = this.wordAlignmentWidth;
        this.alignmentPortion = this.wordAlignmentPortion;
        this.start = this.breakEnd;
        if (this.portionStart < this.start) {
          this.portionFit -= this.breakPortionFit;
          this.portionWidth -= this.breakPortionWidth;
          this.portionStart = this.start;
        }
        this.width -= this.breakWidth;
        // A word moved from the previous line loses its leading contraction.
        if (this.position === this.breakEnd) advance -= leadingTracking;
        else this.width -= this.wordTracking;
        this.decimal = this.wordDecimal === undefined ? undefined : this.wordDecimal - this.breakWidth - this.wordTracking;
        // A partially formatted field carried past the composed tab no longer
        // supplies a decimal separator to the new automatic portion. Writer
        // finalizes that portion against the whole field, like a right tab.
        if (carriedDecimal) this.decimal = Infinity;
        this.number = this.wordNumber;
        this.wordDecimal = this.decimal;
        this.size = this.wordSize; this.descent = this.wordDescent;
      } else {
        yield this.finish();
        this.size = this.wordSize = this.descent = this.wordDescent = 0;
        this.start = this.position;
        this.width = 0;
        this.alignmentWidth = this.alignmentPortion = this.wordAlignmentWidth = this.wordAlignmentPortion = 0;
        this.portionFit = this.portionWidth = 0; this.portionStart = this.position;
        this.wordDecimal = undefined; this.wordNumber = false;
        advance -= leadingTracking;
      }
      this.wordTracking = 0;
      this.breakStart = this.start;
    }
    if (character === "\t") this.tabbed = true;
    const digit = character >= "0" && character <= "9";
    if (this.decimal === undefined && (character === "." || this.number && !digit && character !== "," && character !== "'")) this.decimal = this.width;
    this.number ||= digit;
    if (space) {this.wordDecimal = undefined; this.wordNumber = false;}
    else {
      if (this.wordDecimal === undefined && (character === "." || this.wordNumber && !digit && character !== "," && character !== "'")) this.wordDecimal = this.width;
      this.wordNumber ||= digit;
    }
    this.position += length;
    this.size = Math.max(this.size, ascent);
    this.descent = Math.max(this.descent, descent);
    if (!space) {this.wordSize = Math.max(this.wordSize, ascent); this.wordDescent = Math.max(this.wordDescent, descent);}
    if (character !== "\t") {
      this.portionWidth += advance;
      this.portionFit += fit;
      if (space) {this.breakPortionWidth = this.portionWidth; this.breakPortionFit = this.portionFit;}
    }
    // Writer measures inter-glyph kern in layout twips, not PDF tracking units.
    // Positive kern also occupies a portion after the text; negative kern does
    // not. A carried word starts a fresh portion without its leading contraction.
    const leadingKern = kern < 0 && !hardBlankBoundary && this.position - length > this.portionStart ? kern : 0;
    // A wrapped line starts a fresh pair context, just like its paint span.
    const alignmentPair = this.position - length > this.portionStart ? leadingPair : 0;
    alignmentAdvance += Math.max(0, kern) + leadingKern + alignmentPair;
    this.alignmentWidth += alignmentAdvance;
    this.alignmentPortion += alignmentAdvance;
    if (!space) {
      const wordAdvance = alignmentAdvance - (this.position - length === this.breakEnd ? leadingKern + alignmentPair : 0);
      this.wordAlignmentWidth += wordAdvance;
      this.wordAlignmentPortion += wordAdvance;
      // SwKernPortion::FormatEOL clears positive kern and gives negative kern
      // its absolute width. Only the terminal portion receives this adjustment.
      this.inkAlignmentWidth = this.alignmentWidth + Math.round(this.alignmentPortion * 20) / 20 - this.alignmentPortion - kern;
    }
    this.width += advance;
    if (!space) {this.end = this.position; this.inkWidth = this.width;}
  }
  finish(manualBreak = false) {return this.line(this.start, this.end, this.inkWidth, this.size, this.descent, this.inkAlignmentWidth, manualBreak);}
}

/** Writer's ordinary line has inclusive twip bounds and integer half-glue. */
export function docxCellAlignmentOffset(available: number, centered: boolean, paintWidth: number, layoutWidth: number): number {
  const divisor = centered ? 2 : 1;
  if (!Number.isFinite(layoutWidth)) return (available - paintWidth) / divisor;
  const glue = Math.max(0, Math.round(available * 20) + 1 - Math.round(layoutWidth * 20));
  return Math.floor(glue / divisor) / 20;
}

export function docxCellMargin(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const points = Number(value) / 20;
  if (!value || [...value].some(char => char < '0' || char > '9') || !Number.isFinite(points) || points > 14400)
    throw new Error('Invalid DOCX cell margin');
  return points;
}
