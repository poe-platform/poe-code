import {docxDuotoneImage} from "./docx-image-duotone.js";
import {docxColorReplacementImage} from "./docx-image-color-replacement.js";
import {docxImageRotation, docxInlineImageMargins} from "./docx-image-rotation.js";
import {formatOdtPageField, type OdtPageField} from "./odt-page-field.js";
import type {OdtImageMargins} from "./odt-image.js";
import { docxJustifiedSpaces } from "./docx-justified-spaces.js";
import type {RetainedImage} from "./retained-blocks.js";
import type {SofficeSnapshot} from "./retained-input.js";
import {docxHyperlinkInstruction, docxPageReferenceInstruction, docxStyleReferenceInstruction, docxSectionPagesInstruction, docxSectionInstruction, docxNoteRefInstruction, docxAskInstruction, docxReferenceInstruction, docxSetInstruction, docxArithmeticInstruction, docxFillinInstruction, docxConditionalInstruction, docxMergefieldInstruction, docxSequenceInstruction, docxSequenceFormulaInstruction, docxAutoNumInstruction, docxPropertyInstruction, type DocxDocumentField, type DocxConditionalInstruction, docxPageInstruction, docxFieldWords} from "./docx-body-fields.js";
import { docxRubyAlignment, type DocxRuby } from "./docx-ruby.js";
import { docxRotationAdvance, docxRotationMetrics, sameRotatedRun } from "./docx-character-rotation.js";
import {docxBidiText} from "./docx-bidi.js";
import {DocxCellLines} from "./docx-cell-lines.js";
import {shapeDocxStory, type DocxStoryShapedLine} from "./docx-story-bidi.js";
import { docxDisplayUppercase, docxSmallCaps } from "./docx-small-caps.js";
import { sameRunBorder } from "./docx-run-border.js";
import type { DocxRunBorder } from "./docx-run-border.js";
import { docxIndent, type DocxIndent } from "./docx-indent.js";
import { docxParagraphSpacing } from "./docx-paragraph-spacing.js";
import { docxParagraphProperties } from "./docx-paragraph-properties.js";
import { docxLineAdvance, docxLineSpacing, type DocxLineSpacing } from "./docx-line-spacing.js";
import { formatCounter, formatDocxCounter } from "./retained-docx-numbering.js";
import { docxAutomaticColumnFrames, docxColumnFrames, docxColumnGap, docxExplicitColumn, validateDocxColumnElement, validateDocxColumnImageElement } from "./docx-columns.js";
import { docxRunFont, DocxRunFonts, type DocxFontFamily } from "./docx-run-font.js";
import { docxStyleFonts } from "./docx-style-fonts.js";
import { continuesRunKerning, runKerning } from "./pptx-kerning.js";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { docxDefaultInlineDistance, docxImageDimension } from "./docx-image-size.js";
import { resolvePath } from "@poe-code/safe-fs/core";
import { DocxStoryTable } from "./docx-story-table.js";
import { docxPortionTracking, docxTextTracking, docxCharacterSpacing, docxRunPosition, docxRunSize, docxRunWidth } from "./docx-run-size.js";
import { docxRunColor } from "./docx-color.js";
import { docxEmphasisMetrics, docxFontDescent, docxFontHeight, docxParagraphAscent, docxPosition, docxScript } from "./docx-font-height.js";
import { docxTabLeader, nextDocxTab, type DocxTabStop } from "./docx-tab-stops.js";
import { docxCursorWidth, docxFitWidth } from "./docx-pdf-font.js";
import { PdfError } from "@poe-code/pdf-ast";

export interface DocxStoryStyle { contentControl?: import("./retained-blocks.js").RetainedContentControl | undefined;
  /** Resolved named character style, independent of its effective paint. */
  characterStyle?: number | undefined;
  shadingNone?: boolean | undefined;
  /** Sync page stories retain parsed kerning for qualified ligature shaping;
   * their existing plain painter keeps its independent advances. */
  ligatureKerning?: boolean;
  /** Authored resolved ODT footer span identity; renderer splits keep the same portion. */
  odtPaintPortion?: number;
  storyHref?: SofficeSnapshot | undefined; inheritedFamily?: boolean | undefined; inheritedSize?: boolean | undefined; baselineReset?: boolean | undefined; hidden?: boolean | undefined; ruby?: DocxRuby | undefined; rotation?: boolean | 270 | undefined; noteLabel?: boolean; fontFamilyCs?: string | undefined; sizeCs?: number | undefined; boldCs?: boolean | undefined; italicCs?: boolean | undefined; turkishCase?: boolean; caps?: boolean; smallCaps?: boolean; border?: DocxRunBorder | undefined; borderNone?: boolean | undefined; emphasis?: number | undefined; imprint?: boolean; emboss?: boolean; shadow?: boolean; outline?: boolean; combineBrackets?: string | undefined; combine?: boolean | undefined; horizontalScale?: number | undefined; characterSpacing?: number | undefined; position?: number | undefined; escapementSize?: number | undefined; spaceExpansion?: number; baselineRise?: number | undefined; underlineTab?: boolean; autoKerning?: boolean; sourceFontFamily?: string | undefined; size?: number; layoutSize?: number; bold?: boolean; italic?: boolean; underline?: boolean | number; underlineColor?: string | undefined; strikeWords?: boolean | undefined; strike?: boolean | "double" | "bold" | "/" | "X"; color?: string | undefined; highlight?: boolean | string | undefined; fontFamily?: DocxFontFamily | undefined }

/** Use the paint run boundary for both tracking and tab lookahead. */
function sameStoryRunProperties(left: DocxStoryStyle, right: DocxStoryStyle): boolean {
  return left === right || left.storyHref?.position === right.storyHref?.position && left.storyHref?.size === right.storyHref?.size && left.characterStyle === right.characterStyle && left.shadingNone === right.shadingNone && left.odtPaintPortion === right.odtPaintPortion && sameRunBorder(left.border, right.border) && left.ruby === right.ruby && left.emphasis === right.emphasis && left.emboss === right.emboss && left.imprint === right.imprint
    && left.shadow === right.shadow && left.outline === right.outline && left.horizontalScale === right.horizontalScale && left.characterSpacing === right.characterSpacing
    && left.position === right.position && left.escapementSize === right.escapementSize && left.sourceFontFamily === right.sourceFontFamily && left.spaceExpansion === right.spaceExpansion
    && left.autoKerning === right.autoKerning && left.layoutSize === right.layoutSize && left.size === right.size && left.baselineRise === right.baselineRise
    && (!left.underline && !right.underline || left.noteLabel === right.noteLabel) && left.bold === right.bold && left.italic === right.italic && left.underline === right.underline && left.underlineColor === right.underlineColor
    && left.strike === right.strike && left.color === right.color && left.highlight === right.highlight && left.fontFamily === right.fontFamily;
}

export type StoryBidiStyle = Omit<DocxStoryStyle, "underline" | "bold" | "italic"> & {image?: never; math?: never; start: number; length: number; end: number; bold: boolean; italic: boolean; underline: number};
export interface DocxStoryLine<Image> {
  /** Continuous color-split underlines use the layout origin, independently of glyph paint. */
  commonUnderline?: boolean;
  /** Paragraph direction; combined table rows have no single text frame. */
  direction?: "ltr" | "rtl";
  /** Retain paragraph context once, then reshape its wrapped spans when painting. */
  bidi?: {text: string; styles: StoryBidiStyle[]; direction: "ltr" | "rtl"; paragraphFont?: Pick<DocxStoryStyle, "size" | "bold" | "italic" | "fontFamily"> | undefined};
  bidiSpan?: {start: number; end: number; width: number; x: number; tabPositions: [number, number][]};
  fontAscent?: number;
  fontDescent?: number;
  fontHeight?: number;
  shaped?: DocxStoryShapedLine;
  height: number;
  spaceAfter?: number;
  /** Baseline below the line top; height also includes descent and spacing. */
  ascent?: number;
  runs: ({text: string; x: number; commonUnderlineWidth?: number; tabWidth?: number; breakSpace?: number; borderSpace?: number} & DocxStoryStyle | {image: Image & Pick<RetainedImage, "duotone" | "monochromeThreshold" | "colorMode" | "brightness" | "contrast" | "colorReplacement">; x: number; width: number; height: number; crop?: RetainedImage["crop"]; flipHorizontal?: boolean; flipVertical?: boolean; rotation?: number; y?: number; shadow?: RetainedImage["shadow"]; softEdgeRadius?: number; border?: RetainedImage["border"]})[];
}

export interface DocxStories<Image = Uint8Array> {
  addParaTableSpacing?: boolean;
  /** RTF stories share body layout advances and integer PDF glyph widths. */
  bodyFontMetrics?: boolean;
  columns?: {width: number; gap: number}[];
  columnGap?: number;
  columnCount?: number;
  balanceColumns?: boolean;
  columnSeparator?: boolean;
  columnRtl?: boolean;
  gutter?: number;
  rtlGutter?: boolean;
  gutterAtTop?: boolean;
  mirrorMargins?: boolean;
  titlePage?: boolean;
  first?: { header: DocxStoryPart<Image>[]; footer: DocxStoryPart<Image>[]; headerPresent?: boolean; footerPresent?: boolean };
  even?: { header: DocxStoryPart<Image>[]; footer: DocxStoryPart<Image>[]; headerPresent?: boolean; footerPresent?: boolean };
  headerPresent?: boolean;
  footerPresent?: boolean;
  /** Authored ODT header minimum; enabled headers default to 5 mm. */
  headerMinHeight?: number;
  /** ODT gap below the header, including zero, within its minimum height. */
  headerBottomSpacing?: number;
  /** DOCX headers use authored font metrics without RTF baseline rounding. */
  headerFontMetrics?: boolean;
  /** Retained first-line ascent measured from the authored header top. */
  headerAscent?: number;
  /** RTF footer baseline is anchored by the final line descent. */
  footerDescent?: number;
  /** ODT print-area footer minimum; DOCX uses its separate footer offset. */
  footerMinHeight?: number;
  /** ODT gap above the footer, included within its minimum height. */
  footerTopSpacing?: number;
  header: DocxStoryPart<Image>[];
  footer: DocxStoryPart<Image>[];
  margins: { top: number; bottom: number; left: number; right: number; header: number; footer: number };
}

export type DocxStoryPart<Image> = {leftIndent?: number; rightIndent?: number; firstLineIndent?: number; context?: {style: number; enabled: boolean}; direction?: "ltr" | "rtl"; paragraphFont?: Pick<DocxStoryStyle, "inheritedFamily" | "inheritedSize" | "size" | "sourceFontFamily" | "bold" | "italic">; alignment: "left" | "center" | "right" | "both" | "distribute"; before?: number; after?: number; lineSpacing?: DocxLineSpacing; tabStops?: DocxTabStop[]} | ({text: string; bookmarkReference?: string; pageReference?: string; styleReference?: string; noteref?: {instruction: string; end?: true}; sectionPages?: {instruction: string; end?: true}; section?: {instruction: string; end?: true}; chapterLevel?: number; input?: {variable: string; description: string; value: string}; assignment?: ReturnType<typeof docxSetInstruction>; reference?: string; repeatedReference?: string; userVariable?: Extract<DocxDocumentField, {name: "user-field-get"}>; custom?: Extract<DocxDocumentField, {name: "user-defined"}>; sequence?: string; formula?: string; formulaFromCache?: true; numberFormat?: string; sequenceValue?: number; mergefield?: string; fillin?: string; conditional?: DocxConditionalInstruction; paragraphEnd?: true; bookmarks?: SofficeSnapshot} & DocxStoryStyle) | ({ field: "PAGE" | "NUMPAGES"; odtPageField?: OdtPageField | undefined; pageFieldFormat?: string; numberFormat?: "ROMAN" | "roman" | "alphabetic" | "ALPHABETIC" | "section" } & DocxStoryStyle) | { row: DocxStoryCell<Image>[]; continuesTable?: boolean } | {image: Image & Pick<RetainedImage, "duotone" | "monochromeThreshold" | "colorMode" | "brightness" | "contrast" | "colorReplacement">; width: number; height: number; title?: Image; description?: Image; name?: Image; margins?: OdtImageMargins; pagePosition?: RetainedImage["pagePosition"]; crop?: RetainedImage["crop"]; flipHorizontal?: boolean; flipVertical?: boolean; shadow?: RetainedImage["shadow"]; rotation?: number; softEdgeRadius?: number; border?: RetainedImage["border"]; colorMode?: RetainedImage["colorMode"]};
export interface DocxStoryCell<Image> { width: number; parts: DocxStoryPart<Image>[] }

// Collection bounds must also admit text that DOCX/RTF can preserve but our PDF
// fonts cannot render. Charge one em per unsupported character; rendering still
// uses docxRunWidth and reports its font/shaping error.
export const retainedStoryWidth: typeof docxRunWidth = (text, size, bold, italic, family, autoKerning) => {
  let width = 0, previous = "";
  for (const char of text) {
    try { width += docxRunWidth(char, size, bold, italic, family); }
    catch (error) {
      if (!(error instanceof PdfError) || error.code !== "E_CAPABILITY") throw error;
      width += size;
    }
    if (autoKerning) width += runKerning(previous, char, bold, italic, family) * size;
    previous = char;
  }
  return width;
};

/** Pagination fields stay live; custom, input, conditional, merge, sequence and arithmetic fields retain identity and cache. */
export class DocxStoryContent<Image = never> {
  readonly parts: DocxStoryPart<Image>[] = [];
  private field: { storyHref?: SofficeSnapshot | undefined; userVariable?: Extract<DocxDocumentField, {name: "user-field-get"}> | undefined; pageReference?: string | undefined; bookmarkReference?: string | undefined; styleReference?: string | undefined; noteref?: string | undefined; sectionPages?: string | undefined; section?: string | undefined; date?: boolean; input?: ReturnType<typeof docxAskInstruction>; fixed: boolean; custom?: Extract<DocxDocumentField, {name: "user-defined"}> | undefined; instruction: string; result: boolean; style: DocxStoryStyle; styled: boolean; sequence?: string | undefined; formula?: string | undefined; formulaFromCache?: true | undefined; numberFormat?: string | undefined; mergefield?: string | undefined; fillin?: string | undefined; conditional?: DocxConditionalInstruction | undefined; cache: string } | undefined;
  private readonly bounds: DocxStoryLines<Image>;
  private floatingImages = 0;
  constructor(private readonly width: number, private readonly height: number) { this.bounds = new DocxStoryLines<Image>(width, height, 0, false, retainedStoryWidth); }
  align(alignment: "left" | "center" | "right", lineSpacing?: DocxLineSpacing): void {
    this.bounds.alignment = alignment;
    this.parts.push({alignment, ...(lineSpacing ? {lineSpacing} : {})});
  }
  addRow(cells: DocxStoryCell<Image>[], continuesTable = false): void {
    this.finish();
    for (const line of renderDocxStory([{row: cells}], this.width, this.height, 1, 1, "decimal", false, retainedStoryWidth)) this.bounds.endLine(line.height);
    this.parts.push({row: cells, ...(continuesTable ? {continuesTable: true} : {})});
  }
  addImage(image: Image & Pick<RetainedImage, "duotone" | "monochromeThreshold" | "colorMode" | "brightness" | "contrast" | "colorReplacement">, width: number, height: number, title?: Image, description?: Image, name?: Image, pagePosition?: RetainedImage["pagePosition"], margins?: OdtImageMargins, crop?: RetainedImage["crop"], flipHorizontal = false, flipVertical = false, shadow?: RetainedImage["shadow"], rotation = 0, softEdgeRadius?: number, border?: RetainedImage["border"], colorMode?: RetainedImage["colorMode"]): void {
    if (this.field) {
      if (!this.field.result) throw new Error("Invalid DOCX header/footer field instruction content");
      return;
    }
    // Floating frames consume no line space, so bound their descriptors separately.
    if (pagePosition) {
      if (++this.floatingImages > 1024) throw new Error("DOCX header/footer floating picture limit exceeded");
    } else this.bounds.addImage(image, width, height, margins, crop, flipHorizontal, flipVertical, rotation, shadow, border, softEdgeRadius);
    this.parts.push({image, width, height, ...(colorMode ? {colorMode} : {}), ...(border ? {border} : {}), ...(softEdgeRadius === undefined ? {} : {softEdgeRadius}), ...(rotation ? {rotation} : {}), ...(shadow ? {shadow} : {}), ...(flipHorizontal ? {flipHorizontal} : {}), ...(flipVertical ? {flipVertical} : {}), ...(margins ? {margins} : {}), ...(pagePosition ? {pagePosition} : {}), ...(title ? {title} : {}), ...(description ? {description} : {}), ...(name ? {name} : {}), ...(crop ? {crop} : {})});
  }
  add(text: string, style: DocxStoryStyle & {chapterLevel?: number} = {}): void {
    if (this.field) {
      if (!this.field.result && text.trim()) throw new Error("Invalid DOCX header/footer field instruction content");
      if (this.field.result && (this.field.storyHref || this.field.date || this.field.noteref !== undefined || this.field.section !== undefined || this.field.sectionPages !== undefined)) {
        if (this.field.storyHref) style = {...style, storyHref: this.field.storyHref};
        this.bounds.add(text, style);
        if (text) this.parts.push({text, ...style});
        return;
      }
      if (this.field.result && text && (!this.field.styled || this.field.custom || this.field.input || this.field.userVariable)) {
        this.field.style = {...style};
        this.field.styled = true;
      }
      if (this.field.result && (this.field.userVariable || this.field.pageReference || this.field.bookmarkReference || this.field.styleReference || this.field.input || this.field.custom || this.field.conditional || this.field.mergefield || this.field.fillin !== undefined || this.field.sequence || this.field.formula !== undefined)) {
        this.bounds.add(text, style);
        this.field.cache += text;
      }
      return;
    }
    if (!text) return;
    this.bounds.add(text, style);
    const last = this.parts.at(-1);
    if (last && "text" in last && last.chapterLevel === style.chapterLevel && !last.userVariable && !last.bookmarkReference && !last.pageReference && !last.styleReference && !last.section && !last.noteref && !last.sectionPages && !last.input && !last.assignment && !last.reference && !last.custom && !last.conditional && !last.mergefield && last.fillin === undefined && !last.sequence && last.formula === undefined && !last.paragraphEnd && !last.bookmarks && last.characterStyle === style.characterStyle && last.shadingNone === style.shadingNone && last.odtPaintPortion === style.odtPaintPortion && last.ruby === style.ruby && last.storyHref === style.storyHref && last.inheritedFamily === style.inheritedFamily && last.inheritedSize === style.inheritedSize && last.baselineReset === style.baselineReset && last.hidden === style.hidden && last.combineBrackets === style.combineBrackets && last.combine === style.combine && last.rotation === style.rotation && last.fontFamilyCs === style.fontFamilyCs && last.sizeCs === style.sizeCs && last.boldCs === style.boldCs && last.italicCs === style.italicCs && last.turkishCase === style.turkishCase && last.caps === style.caps && last.smallCaps === style.smallCaps && sameRunBorder(last.border, style.border) && last.borderNone === style.borderNone && last.emphasis === style.emphasis && last.emboss === style.emboss && last.imprint === style.imprint && last.shadow === style.shadow && last.outline === style.outline && last.horizontalScale === style.horizontalScale && last.characterSpacing === style.characterSpacing && last.position === style.position && last.escapementSize === style.escapementSize && last.spaceExpansion === style.spaceExpansion && last.layoutSize === style.layoutSize && last.size === style.size && last.baselineRise === style.baselineRise && last.autoKerning === style.autoKerning && last.ligatureKerning === style.ligatureKerning && last.bold === style.bold && last.italic === style.italic && last.underline === style.underline && last.underlineColor === style.underlineColor && last.strike === style.strike && last.color === style.color && last.highlight === style.highlight && last.fontFamily === style.fontFamily && last.sourceFontFamily === style.sourceFontFamily) last.text += text;
    else this.parts.push({text, ...style});
  }
  simple(instruction: string, style: DocxStoryStyle = {}): void {
    if (this.field) throw new Error("Unsupported nested DOCX header/footer field");
    if (instruction.length > 256) throw new Error("Unsupported DOCX header/footer field instruction");
    const words = docxFieldWords(instruction);
    const parsed = docxPageInstruction(instruction);
    const name = parsed?.field;
    const numberFormat = words[2] === "ROMAN" || words[2] === "roman" || words[2] === "alphabetic" || words[2] === "ALPHABETIC" ? words[2] : undefined;
    if (!name) throw new Error("Unsupported DOCX header/footer field instruction");
    this.bounds.addField(formatCounter(1, parsed.numberFormat ?? "decimal"), style);
    this.parts.push({field: name, ...(numberFormat ? {numberFormat} : parsed.numberFormat ? {pageFieldFormat: parsed.numberFormat} : {}), ...style});
  }
  get hyperlink(): string | undefined {
    return this.field ? docxHyperlinkInstruction(this.field.instruction) : undefined;
  }
  get stringInput(): ReturnType<typeof docxAskInstruction> {
    return this.field ? docxAskInstruction(this.field.instruction) : undefined;
  }
  get stringReference(): string | undefined {
    return this.field ? docxReferenceInstruction(this.field.instruction) : undefined;
  }
  get sequenceFormula(): {sequence: string; formula: string; numberFormat?: string} | undefined {
    return this.field ? docxSequenceFormulaInstruction(this.field.instruction) : undefined;
  }
  get autoNum(): ReturnType<typeof docxAutoNumInstruction> {
    const format = this.field && docxFieldWords(this.field.instruction)[2];
    if (format === "ARABIC" || format === "arabic" || format === "MERGEFORMAT") return;
    return this.field ? docxAutoNumInstruction(this.field.instruction) : undefined;
  }
  get userVariable(): Extract<DocxDocumentField, {name: "user-field-get"}> | undefined {
    const variable = this.field && docxPropertyInstruction(this.field.instruction, "DOCVARIABLE");
    return variable === undefined ? undefined : {name: "user-field-get", variable, id: 0, fixed: false};
  }
  get customProperty(): {property: string; fixed: boolean} | undefined {
    const property = this.field && docxPropertyInstruction(this.field.instruction);
    return property === undefined ? undefined : {property, fixed: this.field!.fixed};
  }
  marker(type: string | undefined, style?: DocxStoryStyle, fixed = false, custom?: Extract<DocxDocumentField, {name: "user-defined"}>, sequence?: {sequence: string; formula?: string; formulaFromCache?: true; numberFormat?: string}, listSeparator = ",", decimalSymbol = ".", reference?: {variable: string; value: string}, input?: ReturnType<typeof docxAskInstruction>, bookmarkReference?: string, userVariable?: Extract<DocxDocumentField, {name: "user-field-get"}>, storyHref?: SofficeSnapshot): void {
    if (type === "begin" && !this.field) this.field = {fixed, instruction: "", result: false, style: {...style}, styled: false, cache: ""};
    else if (type === "separate" && this.field && !this.field.result) {
      this.field.result = true;
      this.field.storyHref = storyHref;
      // DATE keeps its authored result; it must not depend on the conversion clock.
      this.field.date = docxFieldWords(this.field.instruction)[0]?.toUpperCase() === "DATE";
      this.field.noteref = docxNoteRefInstruction(this.field.instruction);
      if (this.field.noteref !== undefined) this.parts.push({text: "", noteref: {instruction: this.field.noteref}});
      this.field.section = docxSectionInstruction(this.field.instruction);
      if (this.field.section !== undefined) this.parts.push({text: "", section: {instruction: this.field.section}});
      this.field.sectionPages = docxSectionPagesInstruction(this.field.instruction);
      if (this.field.sectionPages !== undefined) this.parts.push({text: "", sectionPages: {instruction: this.field.sectionPages}});
      this.field.custom = custom;
      this.field.userVariable = userVariable;
      this.field.input = input;
      this.field.bookmarkReference = bookmarkReference;
      this.field.conditional = docxConditionalInstruction(this.field.instruction);
      this.field.mergefield = docxMergefieldInstruction(this.field.instruction);
      this.field.pageReference = docxPageReferenceInstruction(this.field.instruction);
      this.field.styleReference = docxStyleReferenceInstruction(this.field.instruction);
      this.field.fillin = docxFillinInstruction(this.field.instruction);
      this.field.sequence = sequence?.sequence ?? docxSequenceInstruction(this.field.instruction);
      this.field.formula = sequence?.formula ?? docxArithmeticInstruction(this.field.instruction, listSeparator, decimalSymbol);
      this.field.formulaFromCache = sequence?.formulaFromCache;
      this.field.numberFormat = sequence?.numberFormat;
    } else if (type === "end" && this.field) {
      const field = this.field; this.field = undefined;
      if (field.noteref !== undefined) {
        this.parts.push({text: "", noteref: {instruction: field.noteref, end: true}});
        return;
      }
      if (field.section !== undefined) {
        this.parts.push({text: "", section: {instruction: field.section, end: true}});
        return;
      }
      if (field.sectionPages !== undefined) {
        this.parts.push({text: "", sectionPages: {instruction: field.sectionPages, end: true}});
        return;
      }
      if (field.date || field.storyHref) return;
      // Real closing runs supply their resolved style; fldSimple keeps its cached-run style.
      const assignment = docxSetInstruction(field.instruction);
      if (assignment) this.parts.push({text: "", assignment, ...style ?? field.style});
      else if (field.input) this.parts.push({text: "", input: {...field.input, value: field.cache}, ...style ?? field.style});
      else if (reference) {
        this.bounds.add(reference.value, style ?? field.style);
        this.parts.push({text: reference.value, reference: reference.variable, ...style ?? field.style});
      }
      else if (bookmarkReference) this.parts.push({text: field.cache, bookmarkReference, ...style ?? field.style});
      else if (field.userVariable) this.parts.push({text: field.cache, userVariable: field.userVariable, ...style ?? field.style});
      else if (field.custom) this.parts.push({text: field.cache, custom: field.custom, ...style ?? field.style});
      else if (field.conditional) this.parts.push({text: field.cache, conditional: field.conditional, ...style ?? field.style});
      else if (field.pageReference) this.parts.push({text: field.cache, pageReference: field.pageReference, ...style ?? field.style});
      else if (field.styleReference) this.parts.push({text: field.cache, styleReference: field.styleReference, ...style ?? field.style});
      else if (field.mergefield) this.parts.push({text: field.cache, mergefield: field.mergefield, ...style ?? field.style});
      else if (field.fillin !== undefined) this.parts.push({text: field.cache, fillin: field.fillin, ...style ?? field.style});
      else if (field.sequence) this.parts.push({text: field.cache, sequence: field.sequence, ...(field.formula === undefined ? {} : {formula: field.formula}), ...(field.formulaFromCache ? {formulaFromCache: true} : {}), ...(field.numberFormat ? {numberFormat: field.numberFormat} : {}), ...style ?? field.style});
      else if (field.formula !== undefined) this.parts.push({text: field.cache, formula: field.formula, ...style ?? field.style});
      else this.simple(field.instruction, style ?? field.style);
    } else throw new Error("Invalid or nested DOCX header/footer field");
  }
  instruction(text: string): void {
    if (!this.field || this.field.result || this.field.instruction.length + text.length > 256)
      throw new Error("Invalid DOCX header/footer field instruction");
    this.field.instruction += text;
  }
  endLine(): void {
    if (this.field) throw new Error("Unterminated DOCX header/footer field");
    this.bounds.add("\n");
    this.parts.push({text: "\n", paragraphEnd: true});
  }
  finish(): void {
    if (this.field) throw new Error("Unterminated DOCX header/footer field");
  }
}

/** Keep source text intact; layout and tab lookahead share the painted glyphs. */
function* storyDisplayText(text: string, style: DocxStoryStyle): Generator<{text: string; style: DocxStoryStyle}> {
  if (style.caps) yield {text: docxDisplayUppercase(text, style.turkishCase), style: {...style, caps: false, smallCaps: false}};
  else if (style.smallCaps) {
    const size = style.size ?? 11;
    for (const segment of docxSmallCaps(text, size, style.turkishCase)) yield {
      text: segment.text,
      style: {...style, smallCaps: false, size: segment.size, ...(style.layoutSize === undefined ? {} : {layoutSize: style.layoutSize * segment.size / size}), escapementSize: style.escapementSize ?? size}
    };
  } else yield {text, style};
}

export function renderDocxStory<Image>(parts: readonly DocxStoryPart<Image>[], width: number, height: number, page: number, total: number, pageNumberFormat = "decimal", fontMetrics = false, measure = docxRunWidth, paragraphSpacing = false, signal?: AbortSignal, addParaTableSpacing = false, docxPageStory = false, repeated = false, odtFooter = false, pageCounter = docxPageStory ? formatDocxCounter : formatCounter): DocxStoryLine<Image>[] {
  // Resolve display before shaping, tab measurement and wrapping; keep authored caches intact.
  if (parts.some(part => "text" in part && (part.conditional || part.sequenceValue !== undefined || repeated && part.repeatedReference !== undefined))) parts = parts.map(part => {
    if (!("text" in part)) return part;
    if (repeated && part.repeatedReference !== undefined) return {...part, text: part.repeatedReference};
    if (part.sequenceValue !== undefined) return {...part, text: part.sequenceValue <= 0 && ["I", "i", "A", "a"].includes(part.numberFormat ?? "") ? "" : formatCounter(part.sequenceValue, part.numberFormat === "I" ? "upperRoman" : part.numberFormat === "i" ? "lowerRoman" : part.numberFormat === "A" ? "upperLetter" : part.numberFormat === "a" ? "lowerLetter" : "decimal")};
    if (!part.conditional) return part;
    const {conditional, ...display} = part;
    const greaterEqual = conditional.condition.includes(">=");
    const greater = conditional.condition.includes(">");
    const lessEqual = conditional.condition.includes("<=");
    const [left, right] = conditional.condition.split(greaterEqual ? ">=" : greater ? ">" : lessEqual ? "<=" : "<");
    return {...display, text: (greaterEqual ? Number(left) >= Number(right) : greater ? Number(left) > Number(right) : lessEqual ? Number(left) <= Number(right) : Number(left) < Number(right)) ? conditional.whenTrue : conditional.whenFalse};
  });
  const result: DocxStoryLine<Image>[] = [];
  // Keep U+2011 through wrapping, but fit the glyph Writer will paint.
  const fit: typeof measure = docxPageStory ? (text, ...args) => measure(text.replaceAll("\u2011", "-"), ...args) : measure;
  let lines = new DocxStoryLines<Image>(width, height, 0, fontMetrics, fit, docxPageStory && measure === docxRunWidth, odtFooter), usedHeight = 0;
  const appendLines = () => {
    // Only the completed PDF runs change; authored stories and table cells do not.
    if (docxPageStory) for (const line of lines.lines) for (const run of line.runs)
      if ("text" in run) run.text = run.text.replaceAll("\u2011", "-");
    result.push(...lines.lines);
  };
  let paragraphStart = 0, before = 0, after = 0;
  const finishParagraph = () => {
    if (!paragraphSpacing || lines.lines.length <= paragraphStart) return;
    const first = lines.lines[paragraphStart]!, last = lines.lines.at(-1)!;
    // Keep the text baseline separate from space above and below its line box.
    first.ascent = (first.ascent ?? first.height - 4) + before;
    first.height += before;
    last.ascent ??= last.height - 4;
    last.height += after;
    if (after) last.spaceAfter = after;
  };
  const fieldText = (part: Extract<DocxStoryPart<Image>, {field: string}>) => {
    const format = part.pageFieldFormat ?? (part.numberFormat === "ROMAN" ? "upperRoman" : part.numberFormat === "roman" ? "lowerRoman" : part.numberFormat === "alphabetic" ? "lowerLetter" : part.numberFormat === "ALPHABETIC" ? "upperLetter" : pageNumberFormat);
    if (part.field === "PAGE" && part.pageFieldFormat === undefined && (!part.numberFormat || part.numberFormat === "section") && !part.odtPageField) return pageCounter(page, pageNumberFormat);
    return part.field === "PAGE" ? formatOdtPageField(page, total, format, part.odtPageField) : formatCounter(total, format);
  };
  // Measure through formatting boundaries, but never past another tab or line.
  // Story parts are already bounded by the physical page during collection.
  const tabField = (index: number, offset: number): [number, number] => {
    let advance = 0, decimal: number | undefined, previous = "", previousStyle: DocxStoryStyle | undefined;
    for (; index < parts.length; index++, offset = 0) {
      const part = parts[index]!;
      if ("alignment" in part || "row" in part) break;
      if ("image" in part) {
        if (part.pagePosition) continue;
        const margins = storyImageMargins(part.width, part.height, part.rotation ?? 0, part.margins);
        const distance = (margins?.left ?? 0) + (margins?.right ?? 0);
        advance += Math.min(part.width, Math.max(1, width - distance)) + distance;
        previous = ""; previousStyle = undefined; continue;
      }
      const text = "text" in part ? part.text.slice(offset) : fieldText(part);
      if ("field" in part) { previous = ""; previousStyle = undefined; }
      for (const segment of storyDisplayText(text, part)) for (const char of segment.text) {
        const style = segment.style;
        if (char === "\t" || char === "\n") return [advance, decimal ?? advance];
        if (char === "\u00ad" || char === "\u200b" || char === "\u2060" || char === "\ufeff") {previous = ""; previousStyle = undefined; continue;}
        if (continuesRunKerning(previousStyle, style)) advance += runKerning(previous, char, !!previousStyle!.bold, !!previousStyle!.italic, previousStyle!.fontFamily) * (previousStyle!.layoutSize ?? previousStyle!.size ?? 11) * (previousStyle!.horizontalScale ?? 100) / 100;
        if (char === ".") decimal ??= advance;
        const tracking = docxCharacterSpacing(style.characterSpacing, style.size ?? 11);
        advance += fit(char, style.layoutSize ?? style.size ?? 11, !!style.bold, !!style.italic, style.fontFamily) * (style.horizontalScale ?? 100) / 100
          + (tracking >= 0 || previous && previousStyle && sameStoryRunProperties(previousStyle, style) ? docxPortionTracking(previous, char, tracking) : 0)
          + (char === " " ? style.spaceExpansion ?? 0 : 0);
        previous = char; previousStyle = style;
      }
      if ("field" in part) { previous = ""; previousStyle = undefined; }
    }
    return [advance, decimal ?? advance];
  };
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    if ("alignment" in part) {
      finishParagraph();
      paragraphStart = lines.lines.length;
      before = Math.max(0, (part.before ?? 0) - (addParaTableSpacing ? 0 : after));
      after = part.after ?? 0;
      lines.alignment = part.alignment; lines.lineSpacing = part.lineSpacing;
      lines.setIndent({left: part.leftIndent ?? 0, right: part.rightIndent ?? 0, firstLine: part.firstLineIndent ?? 0});
      lines.direction = part.direction ?? "ltr";
      lines.tabStops = part.tabStops ?? [];
      if (measure === docxRunWidth || measure === docxFitWidth) {
        let end = index + 1;
        while (end < parts.length && !("alignment" in parts[end]!) && !("row" in parts[end]!)) end++;
        const shaped = shapeDocxStory(parts.slice(index, end), width, height, signal, docxPageStory);
        if (shaped) {lines.lines.push(...shaped); index = end - 1;}
      }
    }
    else if ("text" in part) {
      lines.doNotExpandShiftReturn = !!part.paragraphEnd && lines.alignment !== "distribute";
      // A completed field keeps its own layout advance even when the
      // following literal has identical formatting. Glyph widths stay intact.
      const add = part.input || part.assignment || part.reference || part.bookmarkReference || part.fillin !== undefined || part.mergefield || part.custom || part.formula || part.formulaFromCache || part.sequenceValue !== undefined ? lines.addField.bind(lines) : lines.add.bind(lines);
      let start = 0;
      for (let tab = part.text.indexOf("\t"); tab !== -1; tab = part.text.indexOf("\t", start)) {
        add(part.text.slice(start, tab), part);
        lines.tab(part, ...tabField(index, tab + 1));
        start = tab + 1;
      }
      add(part.text.slice(start), part);
    }
    else if ("field" in part) lines.addField(fieldText(part), part);
    else if ("image" in part) { if (!part.pagePosition) lines.addImage(part.image, part.width, part.height, part.margins, part.crop, part.flipHorizontal, part.flipVertical, part.rotation, part.shadow, part.border, part.softEdgeRadius); }
    else {
      finishParagraph();
      appendLines();
      usedHeight += lines.lines.reduce((sum, line) => sum + line.height, 0);
      const row: DocxStoryLine<Image>[] = [{height: 15, runs: []}];
      let x = 0;
      for (const cell of part.row) {
        for (const [index, line] of renderDocxStory(cell.parts, cell.width, height - usedHeight, page, total, pageNumberFormat, fontMetrics, measure, false, signal, false, false, repeated, false, pageCounter).entries()) {
          const target = row[index] ??= {height: 15, runs: []};
          if (line.ascent !== undefined) {
            const descent = Math.max(target.runs.length ? target.height - (target.ascent ?? target.height - 4) : 0, line.height - line.ascent);
            target.ascent = Math.max(target.ascent ?? 0, line.ascent);
            target.height = Math.max(target.height, target.ascent + descent);
          }
          target.height = Math.max(target.height, line.height);
          target.runs.push(...line.runs.map(run => ({...run, x: x + run.x})));
        }
        x += cell.width;
      }
      result.push(...row);
      usedHeight += row.reduce((sum, line) => sum + line.height, 0);
      if (usedHeight > height) throw new Error("DOCX header/footer does not fit on the page");
      lines = new DocxStoryLines<Image>(width, height - usedHeight, 0, fontMetrics, fit, docxPageStory && measure === docxRunWidth, odtFooter);
      paragraphStart = 0; before = 0; after = 0;
    }
  }
  finishParagraph();
  appendLines();
  if (result.reduce((sum, line) => sum + line.height, 0) > height)
    throw new Error("DOCX header/footer does not fit on the page");
  return result;
}

export function docxStoryMargin(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  value = value.trim();
  const points = Number(value) / 20;
  if (!value || [...value].some(char => char < "0" || char > "9") || !Number.isFinite(points) || points > 14400)
    throw new Error("Invalid DOCX header/footer page margin");
  return points;
}

export function docxStoryTarget(kind: string, type: string | undefined, target: string | undefined, mode: string | undefined, owner = "word/document.xml"): string {
  if (!target || target.includes(":") || target.includes("\\") || mode && mode !== "Internal" ||
      !["http://schemas.openxmlformats.org/officeDocument/2006/relationships/", "http://purl.oclc.org/ooxml/officeDocument/relationships/"].some(prefix => type === prefix + kind))
    throw new Error(`Invalid DOCX ${kind} relationship`);
  return resolvePath("/" + owner.slice(0, owner.lastIndexOf("/")), decodeURIComponent(target)).slice(1);
}

/** Lines are bounded by the physical page, even when XML text arrives in chunks. */
export class DocxStoryLines<Image = never> {
  readonly lines: DocxStoryLine<Image>[] = [];
  direction: "ltr" | "rtl" = "ltr";
  alignment: "left" | "center" | "right" | "both" | "distribute" = "left";
  doNotExpandShiftReturn = false;
  roundFootnotePortions = false;
  lineSpacing: DocxLineSpacing | undefined;
  tabStops: readonly DocxTabStop[] = [];
  defaultTabStop: number | undefined;
  private hasTab = false;
  private overflowingSpace = 0;
  private runs: DocxStoryLine<Image>["runs"] = [];
  private line = "";
  private previousCharacter = "";
  private textX = 0;
  private width = 0;
  private left = 0;
  private right = 0;
  private lineHeight = 0;
  private usedHeight = 0;
  private style: DocxStoryStyle = {};
  private border: DocxRunBorder | undefined;
  constructor(private readonly maximum: number, private readonly height: number, firstLine = 0, private readonly fontMetrics = false, private readonly measure = docxRunWidth, private readonly twipAlignment = false, private readonly odtFooter = false) {
    if (maximum < 11) throw new Error("DOCX header/footer has no usable page width");
    if (firstLine >= maximum) throw new Error("Unsupported DOCX paragraph indent: no text width");
    this.width = firstLine; this.textX = firstLine;
  }
  private paragraphText = "";
  private paragraphStyles: (StoryBidiStyle & {portionStart?: true})[] = [];
  private paragraphPortionStart = false;
  private paragraphBytes = 0;
  private paragraphStyle: DocxStoryStyle | undefined;
  private paragraphImages = new Map<number, {image: Image & Pick<RetainedImage, "duotone" | "monochromeThreshold" | "colorMode" | "brightness" | "contrast" | "colorReplacement">; width: number; height: number; margins?: OdtImageMargins | undefined}>();
  addParagraphImage(image: Image & Pick<RetainedImage, "duotone" | "monochromeThreshold" | "colorMode" | "brightness" | "contrast" | "colorReplacement">, width: number, height: number, margins?: OdtImageMargins): void {
    this.paragraphImages.set(this.paragraphBytes, {image, width, height, margins});
    this.paragraphStyle = undefined;
    this.addParagraphText("\0");
    this.paragraphStyle = undefined;
  }
  /** A zero-width bookmark ends the current layout portion, not its paragraph. */
  endParagraphPortion(): void {
    this.paragraphPortionStart = true;
    this.paragraphStyle = undefined;
  }
  addParagraphText(text: string, style: DocxStoryStyle = {}): void {
    if (!text) return;
    // Combined text needs the authored font size for its generated brackets.
    if (style.caps || style.smallCaps && !style.combine) {
      for (const segment of storyDisplayText(text, style)) this.addParagraphText(segment.text, segment.style);
      return;
    }
    if (this.paragraphText.length + text.length > 65536 || this.paragraphStyles.length >= 65536)
      throw new RangeError("Word PDF bidi paragraph working limit exceeded");
    const length = new TextEncoder().encode(text).length;
    const last = this.paragraphStyles.at(-1);
    if (last && (this.paragraphStyle === style || this.paragraphStyle && sameRotatedRun(this.paragraphStyle, style))) {last.length += length; last.end += length;}
    else this.paragraphStyles.push({...style, ...(this.paragraphPortionStart ? {portionStart: true} : {}), start: this.paragraphBytes, length, end: this.paragraphBytes + length,
      bold: !!style.bold, italic: !!style.italic, underline: style.underline === true ? 1 : style.underline || 0});
    this.paragraphPortionStart = false;
    this.paragraphStyle = style;
    this.paragraphText += text; this.paragraphBytes += length;
  }
  endParagraph(signal: AbortSignal, paragraphFont?: Pick<DocxStoryStyle, "size" | "bold" | "italic" | "fontFamily">): void {
    const text = this.paragraphText, styles = this.paragraphStyles;
    // Western controls and positioned portions retain the ordinary line builder's metrics.
    const bidi = docxBidiText(text, styles, false, signal, this.direction, paragraphFont, !styles.some(style => style.position !== undefined) && !text.includes("\u00ad") && !text.includes("\u200b") && !text.includes("\u2060") && !text.includes("\ufeff"), this.roundFootnotePortions);
    if (bidi && this.paragraphImages.size) throw new Error("Unsupported DOCX picture in a shaped note paragraph");
    this.paragraphText = ""; this.paragraphStyles = []; this.paragraphBytes = 0; this.paragraphStyle = undefined; this.paragraphPortionStart = false;
    if (!bidi) {
      const bytes = new TextEncoder().encode(text), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
      for (const style of styles) {
        const picture = this.paragraphImages.get(style.start);
        if (picture) {this.addImage(picture.image, picture.width, picture.height, picture.margins); continue;}
        if (style.portionStart) {this.flushText(); this.textX = this.width;}
        this.add(decoder.decode(bytes.subarray(style.start, style.end)), style);
      }
      this.paragraphImages.clear();
      this.endLine(); return;
    }
    const firstLine = this.lines.length;
    let x = this.width, offset = 0, index = 0;
    const tabPositions = new Map<number, number>();
    const breaker = new DocxCellLines(this.maximum - this.right - x);
    const append = (span: {start: number; end: number}) => {
      const width = this.maximum - this.right - x, shaped = bidi.line(span.start, span.end, width, tabPositions);
      let ascent = 0, descent = 0, natural = 0;
      for (const glyph of shaped.glyphs) {
        const portion = glyph.rubyMetrics ?? glyph.rotationMetrics ?? glyph.combineMetrics;
        if (portion) {
          ascent = Math.max(ascent, portion.ascent);
          descent = Math.max(descent, portion.descent);
          natural = Math.max(natural, portion.ascent + portion.descent);
          continue;
        }
        // Small caps shrink the painted glyph, not the paragraph font band.
        const size = glyph.style?.escapementSize ?? (glyph.style?.smallCaps ? glyph.style.size ?? paragraphFont?.size ?? 11 : glyph.size);
        // Fallback selects the outline, but the resolved CTL face owns the line band.
        const font = glyph.primaryFont ?? glyph.font;
        const height = docxFontHeight(size, false, false, undefined, font);
        // Use the same device rounding for every portion, including the note label.
        const below = height - docxParagraphAscent(size, false, false, undefined, font);
        natural = Math.max(natural, height);
        if (glyph.unicode.trim()) {ascent = Math.max(ascent, height - below); descent = Math.max(descent, below);}
      }
      const height = ascent + descent || 15;
      if (this.usedHeight + height > this.height) throw new Error("DOCX header/footer does not fit on the page");
      this.lines.push({height, runs: [], fontAscent: ascent, fontDescent: descent, fontHeight: natural,
        ...(this.lines.length === firstLine ? {bidi: {text, styles, direction: this.direction, paragraphFont}} : {}),
        bidiSpan: {...span, width, tabPositions: [...tabPositions].filter(([byte]) => byte >= span.start && byte < span.end), x: x + (width - shaped.width) * (this.alignment === "center" ? 0.5 : this.alignment === "right" ? 1 : 0)}});
      this.usedHeight += height;
      tabPositions.clear();
      x = this.left; breaker.maximum = this.maximum - this.right - x;
    };
    for (const character of text) {
      signal.throwIfAborted();
      const length = new TextEncoder().encode(character).length;
      const style = bidi.fontAt(offset)?.style;
      let advance = bidi.widthAt(offset);
      if (character === "\t") {
        let fieldWidth = 0, decimalWidth: number | undefined, byte = offset + length;
        for (const following of text.slice(index + character.length)) {
          signal.throwIfAborted();
          if (following === "\t" || following === "\n" || following === "\r") break;
          if (following === ".") decimalWidth ??= fieldWidth;
          fieldWidth += bidi.widthAt(byte);
          byte += new TextEncoder().encode(following).length;
        }
        const next = nextDocxTab(this.tabStops, x + breaker.width, this.maximum - this.right, fieldWidth, decimalWidth ?? fieldWidth, this.defaultTabStop);
        // Absolute paragraph byte keys, with logical positions relative to this line.
        tabPositions.set(offset, next - x);
        advance = next - x - breaker.width;
      }
      if (style?.ruby && advance > breaker.maximum) throw new Error("Unsupported DOCX ruby: wider than the text column");
      for (const span of breaker.add(character === " " && (style?.ruby || style?.combine) ? "\u00a0" : character, length, advance)) append(span);
      offset += length; index += character.length;
    }
    append(breaker.finish());
    this.width = this.textX = this.left;
  }
  setIndent(indent?: DocxIndent): void {
    this.left = indent?.left ?? 0;
    this.right = indent?.right ?? 0;
    this.width = this.left + (indent?.firstLine ?? 0);
    if (this.maximum - this.right <= Math.max(this.left, this.width)) throw new Error("Unsupported DOCX paragraph indent: no text width");
    this.textX = this.width;
  }
  /** Finish a hanging marker and start its text at or beyond the paragraph origin. */
  finishMarker(): void {
    this.flushText();
    this.width = Math.max(0, this.width); this.textX = this.width;
    this.previousCharacter = "";
  }
  private measureText(text: string, style: DocxStoryStyle): number {
    if (text === "\u00ad" || text === "\u200b" || text === "\u2060" || text === "\ufeff") return 0;
    if (this.roundFootnotePortions) text = text.replaceAll("\u2011", "-");
    const size = style.size ?? 11, tracking = docxCharacterSpacing(style.characterSpacing, size);
    return this.measure(text, style.layoutSize ?? size, !!style.bold, !!style.italic, style.fontFamily, style.autoKerning) * (style.horizontalScale ?? 100) / 100
      + docxTextTracking(text, tracking);
  }
  add(text: string, style: DocxStoryStyle = {}): void {
    if (!text) return;
    if (style.caps || style.smallCaps) {
      for (const segment of storyDisplayText(text, style)) this.add(segment.text, segment.style);
      return;
    }
    if (style.rotation) {
      this.flushText();
      const metrics = docxRotationMetrics(docxRotationAdvance(text, style), style);
      if (this.width + metrics.width > this.maximum - this.right && this.runs.length) this.endLine();
      this.runs.push({...style, text, x: this.width});
      this.width += metrics.width; this.textX = this.width;
      this.lineHeight = Math.max(this.lineHeight, metrics.ascent + metrics.descent);
      this.previousCharacter = "";
      return;
    }
    let previousStyle = this.style;
    if (!sameStoryRunProperties(this.style, style)) {
      this.flushText(); this.textX = this.width; this.style = style;
    }
    const size = style.size ?? 11;
    for (const char of text) {
      if (char === "\u00ad") {
        // An unexpanded soft hyphen ends a paint portion without ink or advance.
        // DocxStoryContent keeps the authored character for editable exports.
        this.flushText();
        this.runs.push({...style, text: char, x: this.width});
        this.textX = this.width; this.previousCharacter = "";
        continue;
      }
      if (this.overflowingSpace) {
        if (char === " ") continue;
        if (char !== "\n") {
          const breakSpace = this.overflowingSpace;
          this.endLine(undefined, true);
          const last = this.lines.at(-1)!.runs.at(-1);
          if (last && "text" in last) last.breakSpace = breakSpace;
        }
      }
      if (char === "\n") {
        if (!this.line && !this.runs.length) this.runs.push({...style, text: "", x: this.textX});
        this.flushText();
        // Explicit breaks leave authored blanks in place, but outside the underline.
        // Walk across style scopes; automatic wraps retain their own decoration span.
        for (let index = this.runs.length - 1; index >= 0; index--) {
          const run = this.runs[index]!;
          if (!("text" in run) || run.tabWidth !== undefined) break;
          let end = run.text.length;
          while (end && run.text[end - 1] === " ") end--;
          if (run.underline && end < run.text.length) {
            if (!end) run.underline = false;
            else {
              const advance = this.measureText(run.text.slice(0, end + 1), run)
                - this.measureText(" ", run);
              this.runs.splice(index + 1, 0, {...run, text: run.text.slice(end), x: run.x + advance, underline: false});
              run.text = run.text.slice(0, end);
            }
          }
          if (end) break;
        }
        this.endLine(undefined, !this.doNotExpandShiftReturn); continue;
      }
      if (char === "\t") { this.tab(style); continue; }
      if (char === "\u200b" || char === "\u2060" || char === "\ufeff") {
        // Writer d1c9e0e4: itrform2/porrst make ZWSP/WJ zero-width;
        // line.txt LB11 also joins literal FEFF (confirmed by WASM).
        // Keep no-break controls until wrapWord has suppressed
        // the preceding hyphen break, including across formatting boundaries.
        // The retained story still owns the authored Unicode.
        this.flushText();
        const last = this.runs.at(-1);
        if (last && (!("text" in last) || last.text !== char)) this.runs.push({text: char, x: this.width});
        this.textX = this.width; this.previousCharacter = "";
        continue;
      }
      this.changeBorder(style.border);
      const clearance = style.border ? style.border.width + style.border.space : 0;
      const expansion = char === " " ? style.spaceExpansion ?? 0 : 0;
      const tracking = docxCharacterSpacing(style.characterSpacing, size);
      // Measure Writer's painted hyphen while retaining the no-break character.
      const display = this.roundFootnotePortions && char === "\u2011" ? "-" : char;
      const width = expansion + this.measure(display, style.layoutSize ?? size, !!style.bold, !!style.italic, style.fontFamily) * (style.horizontalScale ?? 100) / 100 + Math.max(0, tracking);
      if (clearance && width - Math.max(0, tracking) + 2 * clearance > this.maximum - this.left - this.right)
        throw new Error("DOCX header/footer has no usable text width");
      const kern = (continuesRunKerning(previousStyle, style) ? runKerning(this.previousCharacter, char, !!previousStyle.bold, !!previousStyle.italic, previousStyle.fontFamily) * (previousStyle.layoutSize ?? previousStyle.size ?? 11) * (previousStyle.horizontalScale ?? 100) / 100 : 0)
        + (tracking < 0 && this.previousCharacter && sameStoryRunProperties(previousStyle, style) ? docxPortionTracking(this.previousCharacter, char, tracking) : 0);
      if (this.width + width + kern + clearance - Math.max(0, tracking) > this.maximum - this.right && (this.line || this.runs.length || this.width > this.left)) {
        if (char === " ") {
          // A blank cannot displace a fitted word. Consume the boundary blank run,
          // but defer the wrap so a paragraph end or explicit break adds no empty line.
          this.overflowingSpace = width;
          this.flushText();
          for (let index = this.runs.length - 1; index >= 0; index--) {
            const run = this.runs[index]!;
            if (!("text" in run) || run.tabWidth !== undefined) break;
            let end = run.text.length;
            while (end && run.text[end - 1] === " ") end--;
            if (end === run.text.length) break;
            const previousWidth = this.width;
            run.text = run.text.slice(0, end);
            this.width = run.x + this.measureText(run.text, run);
            this.overflowingSpace += previousWidth - this.width;
            if (end) break;
            this.runs.pop();
          }
          this.textX = this.width;
          continue;
        }
        this.wrapWord(char);
        this.add(char, style);
        previousStyle = style;
        continue;
      }
      previousStyle = style;
      this.previousCharacter = expansion ? "" : char;
      // The new paint run starts after the preceding run's contextual advance.
      if (!this.line) this.textX += kern;
      this.lineHeight = Math.max(this.lineHeight, style.size === undefined ? 15 : docxFontHeight(style.escapementSize ?? size, style.bold, style.italic, style.fontFamily));
      if (this.usedHeight + this.lineHeight > this.height) throw new Error("DOCX header/footer does not fit on the page");
      if (expansion) {
        this.flushText(); this.textX = this.width + expansion;
        this.line = char; this.width += width;
        this.flushText(); this.textX = this.width;
      } else { this.line += char; this.width += width + kern; }
    }
  }
  private changeBorder(border?: DocxRunBorder): void {
    if (sameRunBorder(this.border, border)) return;
    this.flushText();
    if (this.border) this.width += this.border.width + this.border.space;
    if (border) this.width += border.width + border.space;
    this.border = border;
    this.textX = this.width;
    this.previousCharacter = "";
  }
  tab(style: DocxStoryStyle, fieldWidth?: number, decimalWidth = fieldWidth): void {
    this.changeBorder();
    this.hasTab = true;
    this.flushText();
    const next = nextDocxTab(this.tabStops, this.width, this.maximum - this.right, fieldWidth, decimalWidth, this.defaultTabStop);
    const dots = fieldWidth === undefined ? "" : docxTabLeader(this.tabStops, this.width, next, character => this.measure(character, style.layoutSize ?? style.size ?? 11, !!style.bold, !!style.italic, style.fontFamily) * (style.horizontalScale ?? 100) / 100);
    if (dots) this.runs.push({...style, text: dots, x: this.width});
    if (next > this.width && style.underlineTab && (style.underline === true || style.underline === 1 || style.underline === 2))
      this.runs.push({...style, text: "", x: this.width, tabWidth: next - this.width, strike: false, highlight: false});
    this.width = next; this.textX = this.width;
    this.previousCharacter = "";
  }
  private wrapWord(following: string): void {
    const pending = !!this.line, style = this.style;
    this.flushText();
    // Search only the current line. A style change must not hide the word's
    // preceding separator; tabs and inline images still bound the search.
    let nextX = this.width;
    for (let index = this.runs.length - 1; index >= 0; index--) {
      const run = this.runs[index]!;
      if (!("text" in run) || run.tabWidth !== undefined) break;
      const measure = (text: string) => this.measureText(text, run);
      if (nextX - run.x - measure(run.text) > 0.001) break;
      nextX = run.x;
      const control = run.text === "\u200b";
      const space = control ? 0 : run.text.lastIndexOf(" ");
      let hyphen = run.text.lastIndexOf("-");
      // The complete fitted hyphen group stays on the preceding line, even
      // when the next character belongs to another formatting run or chunk.
      while (hyphen >= 0 && ["-", "\u2010", "\u2060", "\ufeff"].includes(run.text[hyphen + 1] ?? following))
        hyphen = hyphen ? run.text.lastIndexOf("-", hyphen - 1) : -1;
      const discretionary = run.text === "\u00ad" && following !== "\ufeff"
        && run.x + measure("-") <= this.maximum - this.right;
      following = run.text[0] ?? following;
      const boundary = Math.max(space, hyphen, discretionary ? 0 : -1);
      if (boundary < 0 || boundary === 0 && index === 0 && hyphen < 0) continue;
      const tail = this.runs.splice(index + 1), text = run.text.slice(boundary + 1);
      if (discretionary) {
        // Expand only the chosen break in this paint run. The story parts
        // retain the authored soft hyphen for editable exports and reflow.
        run.text = "-";
      } else if (text) {
        tail.unshift({...run, text});
        run.text = run.text.slice(0, boundary + (hyphen === boundary ? 1 : 0));
        if (hyphen !== boundary) run.breakSpace = measure(" ");
      }
      if (control) this.runs.pop();
      this.width = run.x + measure(run.text);
      this.lineHeight = this.runs.reduce((height, part) => Math.max(height,
        "text" in part ? (part.text === "\u00ad" || part.text === "\u200b" || part.text === "\u2060" || part.text === "\ufeff") ? 0 : part.size === undefined ? 15 : docxFontHeight(part.escapementSize ?? part.size, part.bold, part.italic, part.fontFamily) : Math.max(15, part.height + 2 * (part.y ?? 0) + 4)), 0);
      this.endLine(undefined, true);
      // Replay just the displaced word with its original styles. The normal
      // character loop also bounds words wider than an otherwise empty line.
      for (const part of tail) if ("text" in part) this.add(part.text, pending && part === tail.at(-1) ? style : part);
      return;
    }
    this.endLine(undefined, true);
  }
  private flushText(): void {
    if (this.line) this.runs.push({...(this.style.storyHref ? {storyHref: this.style.storyHref} : {}), ...(this.style.characterStyle === undefined ? {} : {characterStyle: this.style.characterStyle}), ...(this.style.shadingNone ? {shadingNone: true} : {}), ...(this.style.odtPaintPortion === undefined ? {} : {odtPaintPortion: this.style.odtPaintPortion}), ...(this.style.noteLabel && (this.style.underline || this.roundFootnotePortions) ? {noteLabel: true} : {}), ...(this.style.border ? {border: this.style.border} : {}), ...(this.style.emphasis === undefined ? {} : {emphasis: this.style.emphasis}), ...(this.style.emboss === undefined ? {} : {emboss: this.style.emboss}), ...(this.style.imprint === undefined ? {} : {imprint: this.style.imprint}), ...(this.style.shadow === undefined ? {} : {shadow: this.style.shadow}), ...(this.style.outline === undefined ? {} : {outline: this.style.outline}), ...(this.style.horizontalScale === undefined ? {} : {horizontalScale: this.style.horizontalScale}), ...(this.style.characterSpacing === undefined ? {} : {characterSpacing: this.style.characterSpacing}), ...(this.style.position === undefined ? {} : {position: this.style.position}), ...(this.style.escapementSize === undefined ? {} : {escapementSize: this.style.escapementSize}), ...(this.style.autoKerning === undefined ? {} : {autoKerning: this.style.autoKerning}), ...(this.style.baselineRise === undefined ? {} : {baselineRise: this.style.baselineRise}), text: this.line, x: this.textX, ...(this.style.size === undefined ? {} : {size: this.style.size}), ...(this.style.layoutSize === undefined ? {} : {layoutSize: this.style.layoutSize}), bold: !!this.style.bold, ...(this.style.italic === undefined ? {} : {italic: this.style.italic}), underline: this.style.underline ?? false, ...(this.style.underlineColor === undefined ? {} : {underlineColor: this.style.underlineColor}), strike: this.style.strike ?? false, ...(this.style.strikeWords === undefined ? {} : {strikeWords: this.style.strikeWords}), color: this.style.color, highlight: this.style.highlight, fontFamily: this.style.fontFamily, ...(this.style.sourceFontFamily === undefined ? {} : {sourceFontFamily: this.style.sourceFontFamily})});
    this.line = "";
  }
  addField(text: string, style: DocxStoryStyle): void {
    this.flushText(); this.textX = this.width; this.previousCharacter = "";
    this.add(text, style);
    this.flushText(); this.textX = this.width; this.previousCharacter = "";
  }
  addImage(image: Image & Pick<RetainedImage, "duotone" | "monochromeThreshold" | "colorMode" | "brightness" | "contrast" | "colorReplacement">, width: number, height: number, margins?: OdtImageMargins, crop?: RetainedImage["crop"], flipHorizontal = false, flipVertical = false, rotation = 0, shadow?: RetainedImage["shadow"], border?: RetainedImage["border"], softEdgeRadius?: number): void {
    this.changeBorder();
    if (this.overflowingSpace) this.endLine(undefined, true);
    const bounds = storyImageMargins(width, height, rotation, margins);
    const left = bounds?.left ?? 0, right = bounds?.right ?? 0, y = rotation ? bounds?.top ?? 0 : 0;
    // Draw picture bounds include the final twip; bitmap paint keeps its source extent.
    const edge = this.roundFootnotePortions || shadow || softEdgeRadius !== undefined ? 0.05 : 0;
    const available = Math.max(1, this.maximum - left - right - edge);
    if (width > available) { height *= available / width; width = available; }
    if (this.width + left + width + right + edge > this.maximum && (this.line || this.runs.length)) this.endLine();
    this.flushText();
    this.runs.push({image, x: this.width + left, width, height, ...(border ? {border} : {}), ...(shadow ? {shadow} : {}), ...(softEdgeRadius === undefined ? {} : {softEdgeRadius}), ...(rotation ? {rotation, y} : {}), ...(crop ? {crop} : {}), ...(flipHorizontal ? {flipHorizontal} : {}), ...(flipVertical ? {flipVertical} : {})});
    this.previousCharacter = "";
    this.width += left + width + right + edge; this.textX = this.width; this.lineHeight = Math.max(this.lineHeight, 15, height + 2 * y + edge + 4);
    if (this.usedHeight + this.lineHeight > this.height) throw new Error("DOCX header/footer does not fit on the page");
  }
  endLine(height = this.lineHeight || 15, justify = this.alignment === "distribute"): void {
    this.changeBorder();
    if (!this.fontMetrics && this.usedHeight + height > this.height) throw new Error("DOCX header/footer does not fit on the page");
    this.flushText();
    this.runs = this.runs.filter(run => !("text" in run) || run.text !== "\u00ad" && run.text !== "\u200b" && run.text !== "\u2060" && run.text !== "\ufeff");
    for (const boundary of ["\u2011", "\u00a0"]) {
      if (boundary === "\u2011" ? !this.twipAlignment && !this.roundFootnotePortions : !this.roundFootnotePortions) continue;
      this.runs = this.runs.flatMap(run => {
        if (!("text" in run) || !run.text.includes(boundary)) return [run];
        if (boundary === "\u00a0" && (run.underline || run.characterSpacing || run.autoKerning || run.layoutSize
          || run.escapementSize || run.rotation || (run.horizontalScale ?? 100) !== 100)) return [run];
        // Split after wrapping: hard blanks/hyphens have independent Writer
        // widths but no line-break opportunity. The twip pass below completes
        // each logical portion; equivalent XML runs have already coalesced.
        let x = run.x;
        const {breakSpace, ...style} = run;
        const portions = run.text.split(boundary).flatMap((text, index) => index ? [boundary === "\u2011" ? "-" : boundary, text] : [text]).filter(Boolean);
        return portions.map((text, index) => {
          const portion = {...style, text, x, ...(index === portions.length - 1 && breakSpace !== undefined ? {breakSpace} : {})};
          x += this.measureText(text, run);
          return portion;
        });
      });
    }
    const expand = justify && (this.alignment === "both" || this.alignment === "distribute");
    if (expand && !this.hasTab) {
      // Boundary blanks do not belong to the stretched line, including blanks
      // left in an earlier run when the next styled word is moved to a new line.
      for (let index = this.runs.length - 1; index >= 0; index--) {
        const run = this.runs[index]!;
        if (!("text" in run) || run.tabWidth !== undefined) break;
        let end = run.text.length;
        while (end && run.text[end - 1] === " ") end--;
        const text = run.text.slice(0, end);
        if (text.length === run.text.length) break;
        this.width = run.x + this.measureText(text, run);
        run.text = text;
        if (text) break;
      }
      const gaps = this.runs.reduce((count, run) => count + ("text" in run ? run.text.split(" ").length - 1 : 0), 0);
      // Writer rounds each text portion to twips before distributing space.
      // Keep the existing unrounded advances for painting and wrapping.
      const width = this.runs.reduce((width, run) => {
        if (!("text" in run)) return width;
        const measured = this.measureText(run.text, run);
        const size = run.layoutSize ?? run.size ?? 11;
        const layout = this.roundFootnotePortions ? measured + (docxCursorWidth(run.text, size, !!run.bold, !!run.italic, run.fontFamily)
          - this.measure(run.text, size, !!run.bold, !!run.italic, run.fontFamily)) * (run.horizontalScale ?? 100) / 100 : measured;
        return width + Math.round(layout * 20) / 20 - measured;
      }, this.width);
      // Subtract in whole twips: 8.4pt / 14 gaps must not floor to 11 twips.
      const glueTwips = Math.max(0, this.roundFootnotePortions
        ? Math.round((this.maximum - this.right) * 20) + 1 - Math.round(width * 20)
        : Math.round((this.maximum - this.right - width) * 20));
      const spacingTwips = gaps ? glueTwips / gaps : 0;
      const spacing = spacingTwips / 20;
      if (spacing) {
        let offset = 0;
        this.runs = this.runs.flatMap((run): DocxStoryLine<Image>["runs"] => {
          if (!("text" in run)) return [{...run, x: run.x + offset}];
          if (this.roundFootnotePortions && !run.characterSpacing && !run.autoKerning && !run.layoutSize
            && !run.escapementSize && !run.rotation && (run.horizontalScale ?? 100) === 100) {
            // Keep one cumulative layout grid per real formatting portion. Word
            // fragments must not restart its rounding or use legacy paint widths.
            const size = run.size ?? 11, twips = Math.floor(spacingTwips);
            const grid = docxJustifiedSpaces(size, !!run.bold, !!run.italic, run.fontFamily);
            const parts: DocxStoryLine<Image>["runs"] = [];
            const words = run.text.split(" ");
            let x = run.x + offset;
            for (const [index, word] of words.entries()) {
              if (word) {
                parts.push({...run, text: word, x});
                grid.append(word);
                for (const character of word) x += docxRunWidth(character, size, !!run.bold, !!run.italic, run.fontFamily, false, 0, true);
              }
              if (index < words.length - 1) {
                const before = index || word ? index < words.length - 2 || words.at(-1) ? Math.floor(twips / 2) : twips : 0;
                const [leading, trailing] = grid.space(before, twips - before);
                parts.push({...run, text: " ", x: x + leading});
                x += leading + docxRunWidth(" ", size, !!run.bold, !!run.italic, run.fontFamily, false, 0, true) + trailing;
              }
            }
            // Writer's CalcNewBlock keeps hundredths of a twip (spacing
            // precision 100). CalcSpacing multiplies by the portion's spaces
            // before truncating; Move adds that expansion to its rounded width.
            // Keep cumulative glyph painting and its PDF rounding independent.
            const spaceAdd = Math.trunc(glueTwips * 100 / gaps);
            offset += Math.round(docxFitWidth(run.text, size, !!run.bold, !!run.italic, run.fontFamily) * 20) / 20
              - this.measureText(run.text, run) + Math.trunc((words.length - 1) * spaceAdd / 100) / 20;
            return parts;
          }
          let x = run.x, loss = 0;
          return run.text.split(" ").map((word, index, words) => {
            const text = word + (index < words.length - 1 ? " " : "");
            if (index && run.autoKerning) x += runKerning(" ", word.slice(0, 1), !!run.bold, !!run.italic, run.fontFamily) * (run.layoutSize ?? run.size ?? 11);
            const result = {...run, text, x: x + offset - loss};
            x += this.measureText(text, run);
            if (index < words.length - 1) {
              // Writer lays out in twips, then exports integer PDF adjustments.
              // A space inside a run shares its expansion across both sides.
              const twips = Math.floor(spacingTwips), size = run.size ?? 11;
              const before = index || word ? index < words.length - 2 || words.at(-1) ? Math.floor(twips / 2) : twips : 0;
              const painted = -(Math.trunc(-before / 20 / size * 1000 + 0.5) + Math.trunc(-(twips - before) / 20 / size * 1000 + 0.5)) * size / 1000;
              offset += spacing;
              loss += spacing - painted;
            }
            return result;
          });
        });
      }
    }
    let offset = (this.maximum - this.right - this.width) * (this.alignment === "center" ? 0.5 : this.alignment === "right" ? 1 : 0);
    if ((this.twipAlignment || this.odtFooter) && !this.hasTab && (this.alignment === "center" || this.alignment === "right")) {
      // Recover hmtx layout advances without losing kerning, tracking, borders
      // or image widths already accumulated by the line builder. Painting and
      // wrapping retain their existing advances, including across style runs.
      const width = this.twipAlignment ? this.runs.reduce((width, run) => {
        if (!("text" in run) || run.rotation) return width;
        const size = run.layoutSize ?? run.size ?? 11;
        return width + (docxCursorWidth(run.text, size, !!run.bold, !!run.italic, run.fontFamily)
          - this.measure(run.text, size, !!run.bold, !!run.italic, run.fontFamily)) * (run.horizontalScale ?? 100) / 100;
      }, this.width) : this.width;
      // ODT footers keep their standard-font layout widths; physical glyph
      // advances and decoration widths are independent of paragraph alignment.
      // Writer's line interval includes its right endpoint. Right alignment
      // consumes all integer glue; center alignment consumes integer half.
      // Removing accumulated paint widths can leave an exact half-twip just below its boundary.
      const glue = Math.max(0, Math.round((this.maximum - this.right) * 20) + 1 - Math.round(width * 20 + 1e-9));
      offset = (this.alignment === "center" ? Math.trunc(glue / 2) : glue) / 20;
    }
    for (const run of this.runs) run.x += offset;
    // A removed wrap separator still paints inside its border when the full
    // portion, including right padding, fits. Underlines retain their own span.
    const last = this.runs.at(-1);
    if (last && "text" in last && last.border && last.breakSpace
      && last.x + this.measureText(last.text, last) + last.breakSpace + last.border.width + last.border.space <= this.maximum - this.right)
      last.borderSpace = last.breakSpace;
    let ascent: number | undefined;
    if (this.fontMetrics || this.runs.some(run => "text" in run && (run.border || run.emphasis || run.position !== undefined))) {
      // Adjacent baselines span this line's descent and the next line's ascent.
      // Resolve both from the complete line, including raised text and images.
      // Scripts and small caps retain the original bounds at reduced paint sizes.
      ascent = 0;
      let descent = 0;
      for (const run of this.runs) {
        if ("text" in run) {
          const size = run.escapementSize ?? run.size ?? 11, rise = run.escapementSize === undefined ? run.baselineRise ?? 0 : 0;
          const family = run.fontFamily ?? docxRunFont(run.sourceFontFamily);
          const clearance = run.border ? run.border.width + run.border.space : 0;
          if (run.position !== undefined) {
            const bounds = docxPosition(run.position, size, run.bold, run.italic, family);
            ascent = Math.max(ascent, bounds.ascent + clearance);
            descent = Math.max(descent, bounds.descent + clearance);
            continue;
          }
          const emphasis = run.emphasis ? docxEmphasisMetrics(run.emphasis, size, run.bold, run.italic, family) : undefined;
          const above = emphasis?.ascent ?? docxParagraphAscent(size, run.bold, run.italic, family);
          ascent = Math.max(ascent, above + rise + clearance);
          descent = Math.max(descent, (emphasis?.descent ?? docxFontHeight(size, run.bold, run.italic, family) - above) - rise + clearance);
        } else ascent = Math.max(ascent, run.height + 2 * (run.y ?? 0) + (run.shadow || run.softEdgeRadius !== undefined ? 0.05 : 0));
      }
      if (!this.runs.length) {
        ascent = docxParagraphAscent(11);
        descent = docxFontHeight(11) - ascent;
      }
      // Both DOCX and imported RTF apply authored spacing to resolved font
      // bounds. Proportional leading changes pitch without moving the ascent.
      if (this.fontMetrics || this.runs.some(run => "text" in run && (run.border || run.emphasis || run.position))) {
        const natural = ascent + descent;
        height = docxLineAdvance(natural, this.lineSpacing);
        if (this.lineSpacing?.rule === "exact") ascent = Math.trunc(height * 20 * 4 / 5) / 20;
        else if (this.lineSpacing?.rule === "atLeast") ascent += height - natural;
      }
      if (this.usedHeight + height > this.height) throw new Error("DOCX header/footer does not fit on the page");
    } else if (this.lineSpacing) {
      // ODT stories retain their existing ascent and apply the authored pitch.
      height = docxLineAdvance(height, this.lineSpacing);
      if (this.usedHeight + height > this.height) throw new Error("DOCX header/footer does not fit on the page");
    }
    if ((this.twipAlignment && !this.hasTab || this.roundFootnotePortions) && !expand && (this.roundFootnotePortions || this.runs.every(run => "text" in run))) {
      // Writer advances whole formatting portions on its twip device. Keep
      // glyph widths and line fitting independent; identical XML runs have
      // already joined into one portion. Tabs retain their explicit anchors.
      let adjustment = 0, end: number | undefined;
      for (const run of this.runs) {
        if (!("text" in run)) {run.x += adjustment; end = undefined; continue;}
        // A tab starts a new anchored field; do not carry rounding across it.
        if (this.roundFootnotePortions && end !== undefined && Math.abs(run.x - end) > 0.001) adjustment = 0;
        end = run.x + this.measureText(run.text, run);
        run.x += adjustment;
        if ((!run.noteLabel || this.roundFootnotePortions) && !run.tabWidth && (this.roundFootnotePortions || run.fontFamily === "Arial" || run.fontFamily === "Times New Roman")
          && !run.characterSpacing && !run.autoKerning && !run.layoutSize && !run.escapementSize
          && !run.rotation && (run.horizontalScale ?? 100) === 100) {
          const size = run.size ?? 11;
          const width = docxFitWidth(run.text, size, !!run.bold, !!run.italic, run.fontFamily);
          adjustment += Math.round(width * 20) / 20 - this.measureText(run.text, run);
        }
      }
    }
    const first = this.runs[0];
    const commonUnderline = !this.hasTab && this.runs.length > 1 && first && "text" in first && !!first.underline
      && !first.border && !first.escapementSize && !first.baselineRise && !first.rotation
      && !first.outline && !first.shadow && !first.emboss && !first.imprint
      // Absent spacing and an explicit zero share decoration metrics. Keep
      // their glyph portions separate; only common underline selection agrees.
      && this.runs.every(run => "text" in run && (first.characterSpacing ?? 0) === (run.characterSpacing ?? 0)
        && sameStoryRunProperties({...first, color: run.color, underlineColor: run.underlineColor, characterSpacing: run.characterSpacing}, run))
      && this.runs.some(run => "text" in run && (run.color !== first.color || run.underlineColor !== first.underlineColor));
    if (this.twipAlignment && commonUnderline && (first.underline === true || first.underline === 1 || first.underline === 2)
      && !first.characterSpacing && !first.autoKerning && !first.layoutSize && !first.smallCaps && !first.emphasis
      && (first.horizontalScale ?? 100) === 100) {
      for (const run of this.runs) if ("text" in run && !run.breakSpace
        && [...run.text].every(character => character >= " " && character <= "~")) {
        // Common portions stretch to a whole-twip font width before the PDF
        // device truncates to tenths of a point. Isolated underlines do not.
        const width = docxFitWidth(run.text, run.size ?? 11, !!run.bold, !!run.italic, run.fontFamily);
        run.commonUnderlineWidth = Math.floor(Math.round(width * 20) / 2) / 10;
      }
    }
    this.lines.push({height, direction: this.direction, ...(ascent === undefined ? {} : {ascent}), ...(commonUnderline ? {commonUnderline: true} : {}), runs: this.runs});
    this.usedHeight += height;
    this.hasTab = false;
    this.previousCharacter = "";
    this.overflowingSpace = 0;
    this.runs = []; this.width = this.left; this.textX = this.left; this.lineHeight = 0;
  }
}

export function docxStoryLayout<Image>(width: number, height: number, stories?: DocxStories<Image>, page = 1, total = 1, pageNumber = page, margins = stories?.margins, sectionPage = page, pageNumberFormat = "decimal", signal?: AbortSignal, measure = stories?.bodyFontMetrics ? docxFitWidth : docxRunWidth) {
  const floatingImages: Extract<DocxStoryPart<Image>, {image: Image}>[] = [];
  if (!stories || !margins) return {left: 54, contentWidth: Math.max(1, width - 108), top: height - 72, baselineInset: 0, bottom: 54, headerY: 0, footerY: 0, header: [], footer: [], floatingImages};
  const selected = sectionPage === 1 && stories.titlePage !== false && stories.first ? stories.first : page % 2 === 0 && stories.even ? stories.even : stories;
  const collectImages = (parts: DocxStoryPart<Image>[]) => {
    for (const part of parts) {
      signal?.throwIfAborted();
      if ("image" in part && part.pagePosition) floatingImages.push(part);
      else if ("row" in part) for (const cell of part.row) collectImages(cell.parts);
    }
  };
  collectImages(selected.header); collectImages(selected.footer);
  // Only an earlier physical page using this variant counts as a repetition.
  // Page-number restarts and repeated layout probes do not reset SET state.
  const previousSectionPage = sectionPage - (stories.even ? 2 : 1);
  const repeated = selected !== stories.first && previousSectionPage > 0
    && !(previousSectionPage === 1 && stories.titlePage !== false && stories.first);
  const sideGutter = stories.gutterAtTop ? 0 : stories.gutter ?? 0;
  const left = (stories.mirrorMargins && page % 2 === 0 ? margins.right : margins.left) + (stories.rtlGutter ? 0 : sideGutter);
  const storyWidth = width - margins.left - margins.right - sideGutter;
  const contentWidth = stories.columns?.[stories.columnRtl ? stories.columns.length - 1 : 0]?.width ?? (stories.columnGap === undefined ? storyWidth : (storyWidth - stories.columnGap * ((stories.columnCount ?? 2) - 1)) / (stories.columnCount ?? 2));
  if (stories.columns && (stories.columns.length !== stories.columnCount ||
      Math.abs(stories.columns.reduce((sum, column, index) => sum + column.width + (index + 1 < stories.columns!.length ? column.gap : 0), 0) - storyWidth) > 0.05))
    throw new Error("Invalid DOCX explicit columns: count or total width");
  // Each physical frame needs at least one twip. Bound automatic allocation
  // before constructing the array, then check the normalized explicit frames.
  if (stories.columnGap !== undefined && (!Number.isFinite(contentWidth) || contentWidth <= 0 ||
      (stories.columnCount ?? 2) > Math.floor(storyWidth * 20)))
    throw new Error("Invalid DOCX columns: no usable column width");
  if (stories.columnGap === undefined && contentWidth < 11) throw new Error("DOCX header/footer leaves no usable body area");
  const columns = stories.columns ? docxColumnFrames(stories.columns, storyWidth)
    : stories.columnGap === undefined ? undefined : docxAutomaticColumnFrames(stories.columnCount ?? 2, stories.columnGap, storyWidth);
  if (columns?.some(column => !Number.isFinite(column.left) || !Number.isFinite(column.width) || column.width <= 0))
    throw new Error("Invalid DOCX columns: no usable column width");
  const header = renderDocxStory(selected.header, storyWidth, height, pageNumber, total, pageNumberFormat, !!stories.headerFontMetrics || stories.headerAscent !== undefined, measure, stories.headerFontMetrics, signal, stories.addParaTableSpacing, stories.headerFontMetrics, repeated);
  const footerSpacing = stories.footerDescent === undefined;
  const footerMetrics = stories.footerDescent !== undefined
    || stories.footerMinHeight === undefined && !selected.footer.some(part => "row" in part);
  const footer = renderDocxStory(selected.footer, storyWidth, height, pageNumber, total, pageNumberFormat, footerMetrics, measure, footerSpacing, signal, stories.addParaTableSpacing, stories.headerFontMetrics, repeated, stories.footerMinHeight !== undefined);
  // Reserve the widest page number before placing body content.
  const reservedHeader = renderDocxStory(selected.header, storyWidth, height, pageNumber + Math.max(0, total - page), total, pageNumberFormat, !!stories.headerFontMetrics || stories.headerAscent !== undefined || stories.headerBottomSpacing !== undefined, measure, stories.headerFontMetrics, signal, stories.addParaTableSpacing, stories.headerFontMetrics, repeated);
  const headerHeight = reservedHeader.reduce((sum, line) => sum + line.height, 0);
  const footerHeight = renderDocxStory(selected.footer, storyWidth, height, pageNumber + Math.max(0, total - page), total, pageNumberFormat, footerMetrics, measure, footerSpacing, signal, stories.addParaTableSpacing, stories.headerFontMetrics, repeated, stories.footerMinHeight !== undefined).reduce((sum, line) => sum + line.height, 0);
  // Anchor imported RTF headers using the resolved first line, including scripts,
  // images and line spacing. Runs that wrapped away cannot move its top.
  const headerAscent = header[0]?.ascent ?? 0;
  const headerY = header.length && stories.headerAscent !== undefined
    ? Math.round((height - margins.header - headerAscent) * 10) / 10 + headerAscent
    : height - margins.header;
  const renderedFooterHeight = footer.reduce((sum, line) => sum + line.height, 0);
  // Only runs left on the final rendered line anchor a footer. Spacing
  // changes its line box, while baseline-aligned images add no descent.
  let footerDescent = 0;
  if (footerMetrics) for (const run of footer.at(-1)?.runs ?? []) if ("text" in run) {
    const size = run.escapementSize ?? run.size ?? 11, family = run.fontFamily ?? docxRunFont(run.sourceFontFamily);
    // Signed escapement retains the source descent when raising a run and
    // expands it when lowering one, just as in the paragraph line box.
    footerDescent = Math.max(footerDescent, (run.border ? run.border.width + run.border.space : 0) + (run.position !== undefined
      ? docxPosition(run.position, size, run.bold, run.italic, family).descent
      : run.emphasis ? docxEmphasisMetrics(run.emphasis, size, run.bold, run.italic, family).descent
      : stories.footerDescent !== undefined || run.escapementSize !== undefined || run.baselineRise || run.border
        ? Math.round(docxFontDescent(size, run.bold, run.italic, family) * 20) / 20
          - (run.escapementSize === undefined ? run.baselineRise ?? 0 : 0)
        // Ordinary DOCX portions subtract the separately device-rounded ascent
        // from their line height; rounding raw descent can differ by a twip.
        : docxFontHeight(size, run.bold, run.italic, family)
          - docxParagraphAscent(size, run.bold, run.italic, family)));
  }
  for (const glyph of footer.at(-1)?.shaped?.glyphs ?? []) if (glyph.unicode.trim()) {
    const style = glyph.style;
    // Ordinary shaped portions use the same line-box descent as plain runs.
    // Keep imported, decorated and positioned portions on their existing metrics.
    footerDescent = Math.max(footerDescent, stories.footerDescent !== undefined || stories.footerMinHeight !== undefined
      || style?.position !== undefined || style?.escapementSize !== undefined || style?.baselineRise || style?.emphasis || style?.border
      || glyph.baselineRise || glyph.y || glyph.rotationMetrics || glyph.rubyMetrics || glyph.combineMetrics
      ? Math.round(docxFontDescent(glyph.size, false, false, undefined, glyph.font) * 20) / 20
      : docxFontHeight(glyph.size, false, false, undefined, glyph.font)
        - docxParagraphAscent(glyph.size, false, false, undefined, glyph.font));
  }
  // DOCX proportional paragraph leading is based on the paragraph-mark font.
  // It remains below the final baseline even when its runs change font size.
  let footerLeading = 0;
  if (stories.footerDescent === undefined && stories.footerMinHeight === undefined) {
    const paragraph = selected.footer.filter(part => "alignment" in part).at(-1);
    if (paragraph && "alignment" in paragraph && paragraph.lineSpacing?.rule === "auto") {
      const font = paragraph.paragraphFont;
      const natural = docxFontHeight(font?.size ?? 11, font?.bold, font?.italic, docxRunFont(font?.sourceFontFamily));
      footerLeading = docxLineAdvance(natural, paragraph.lineSpacing) - natural;
    } else if (paragraph && "alignment" in paragraph && paragraph.lineSpacing?.rule === "exact") {
      const last = footer.at(-1);
      // Exact spacing fixes the final box as well as the baseline pitch.
      if (last?.ascent !== undefined) footerDescent = last.height - last.ascent - (last.spaceAfter ?? 0);
    }
  }
  let footerY = !footerMetrics || !footer.length ? margins.footer - 1 + renderedFooterHeight
    : (stories.footerDescent === undefined ? margins.footer + footerDescent + footerLeading : Math.round((margins.footer + footerDescent) * 10) / 10) + renderedFooterHeight - (footer.at(-1)!.height - footer.at(-1)!.ascent! - (footer.at(-1)!.spaceAfter ?? 0));
  if (stories.footerMinHeight !== undefined && footer.length) {
    const first = footer[0]!, last = footer.at(-1)!;
    let ascent = 0, descent = 0;
    for (const run of first.runs) if ("text" in run)
      ascent = Math.max(ascent, docxParagraphAscent(run.size ?? 11, run.bold, run.italic, run.fontFamily));
    for (const run of last.runs) if ("text" in run) {
      const size = run.size ?? 11;
      descent = Math.max(descent, Math.round(docxFontHeight(size, run.bold, run.italic, run.fontFamily) * 20) / 20
        - docxParagraphAscent(size, run.bold, run.italic, run.fontFamily));
    }
    if (!first.runs.length) ascent = docxParagraphAscent(11);
    if (!last.runs.length) descent = Math.round(docxFontHeight(11) * 20) / 20 - docxParagraphAscent(11);
    // The first ascent and final descent bound the footer's occupied area.
    // Keep the existing baseline pitch; only anchor that area to the print bottom.
    const contentHeight = ascent + renderedFooterHeight - first.height + descent;
    footerY = margins.footer + Math.max(stories.footerMinHeight, contentHeight) - ascent + first.height - 4;
  }
  const baselineInset = 11;
  let headerBottom = headerHeight ? headerY - headerHeight - 16 + baselineInset : height;
  if (reservedHeader.length && (stories.headerAscent !== undefined || stories.headerFontMetrics && !selected.header.some(part => "row" in part))) {
    const last = reservedHeader.at(-1)!;
    let descent = 0;
    for (const run of last.runs) if ("text" in run) {
      const size = run.escapementSize ?? run.size ?? 11;
      const family = run.fontFamily ?? docxRunFont(run.sourceFontFamily);
      descent = Math.max(descent, (run.border ? run.border.width + run.border.space : 0) + (run.position !== undefined
        ? docxPosition(run.position, size, run.bold, run.italic, family).descent
        : run.emphasis ? docxEmphasisMetrics(run.emphasis, size, run.bold, run.italic, family).descent
        : docxFontHeight(size, run.bold, run.italic, family)
          - docxParagraphAscent(size, run.bold, run.italic, family) - (run.escapementSize === undefined ? run.baselineRise ?? 0 : 0)));
    }
    for (const glyph of last.shaped?.glyphs ?? []) if (glyph.unicode.trim())
      descent = Math.max(descent, docxFontHeight(glyph.size, false, false, undefined, glyph.font) - docxParagraphAscent(glyph.size, false, false, undefined, glyph.font));
    // The final DOCX line retains paragraph-mark leading below its font box.
    // After-spacing belongs to the occupied frame, not the text baseline.
    let leading = 0;
    if (stories.headerFontMetrics) {
      const paragraph = selected.header.filter(part => "alignment" in part).at(-1);
      if (paragraph && "alignment" in paragraph && paragraph.lineSpacing?.rule === "auto") {
        const font = paragraph.paragraphFont;
        const natural = docxFontHeight(font?.size ?? 11, font?.bold, font?.italic, docxRunFont(font?.sourceFontFamily));
        leading = docxLineAdvance(natural, paragraph.lineSpacing) - natural;
      } else if (paragraph && "alignment" in paragraph && paragraph.lineSpacing?.rule === "exact") {
        descent = last.height - last.ascent! - (last.spaceAfter ?? 0);
      }
    }
    // Reserve from the unrounded header top. Imported RTF ascent can include
    // larger runs that wrapped away; the body adds its own resolved ascent.
    headerBottom = height - margins.header - headerHeight + last.height - last.ascent! - descent - leading - (last.spaceAfter ?? 0);
  }
  if (reservedHeader.length && stories.headerBottomSpacing !== undefined) {
    // ODT frames begin at the print-area top, independently of header paint.
    // The default 5 mm minimum includes the gap, just like an authored minimum.
    headerBottom = height - margins.header - Math.max(stories.headerMinHeight ?? Math.round(5 * 72 / 25.4 * 20) / 20,
      headerHeight + stories.headerBottomSpacing);
  }
  const top = Math.min(height - margins.top - (stories.gutterAtTop ? stories.gutter ?? 0 : 0), headerBottom) - baselineInset;
  // RTF footers consume the authored bottom-margin spacing as they grow.
  // Their occupied line boxes plus the edge distance bound the body; adding
  // the DOCX story gap reserves that spacing twice and breaks pages early.
  const bottom = Math.max(margins.bottom, footerHeight ? margins.footer + Math.max(footerHeight, stories.footerMinHeight ?? 0)
    + (stories.footerDescent === undefined ? 8 : 0) : 3);
  // top is a baseline cursor. Validate the physical body rectangle here;
  // each renderer checks its resolved line metrics before advancing pages.
  if (top + baselineInset <= bottom || header.length && headerY > height || footer.length && footerY > height)
    throw new Error("DOCX header/footer leaves no usable body area");
  return {left, contentWidth: columns?.[stories.columnRtl ? columns.length - 1 : 0]?.width ?? contentWidth, columns, top, baselineInset, bottom, headerY, footerY, header, footer, floatingImages};
}

const attribute = (element: XmlElement, name: string) => element.attributes.find(attr => attr.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {
  yield root;
  for (const child of root.children) yield* elements(child);
}

export function parseDocxStories(root: XmlElement, entries: Map<string, Uint8Array>, width: number, height: number): DocxStories[] {
  const sections = [...elements(root)].filter(element => element.localName === "sectPr");
  const sectionColumns = sections.map(section => {
    let columnGap: number | undefined, columnCount = 1, columnSeparator = false;
    let explicitColumns: DocxStories["columns"];
    const columns = section.children.filter(child => child.localName === "cols");
    if (columns.length > 1) throw new Error("Unsupported DOCX duplicate columns");
    for (const cols of columns) {
      const gap = docxColumnGap(attribute(cols, "num"), attribute(cols, "equalWidth"), attribute(cols, "sep"), attribute(cols, "space"), cols.children.length > 0);
      if (cols.children.length) {
        if (cols.children.some(child => child.localName !== "col")) throw new Error("Invalid DOCX explicit columns");
        explicitColumns = cols.children.map(child => docxExplicitColumn(attribute(child, "w"), attribute(child, "space")));
      }
      if (gap !== undefined) { columnGap = gap; columnCount = explicitColumns?.length ?? Number(attribute(cols, "num")); columnSeparator = ["1", "true", "on"].includes(attribute(cols, "sep") ?? ""); }
    }
    const sectionBidi = section.children.find(child => child.localName === "bidi");
    const columnRtl = !!sectionBidi && !["0", "false", "off"].includes(attribute(sectionBidi, "val") ?? "");
    if (sections.length > 1 && (explicitColumns || columnGap !== undefined && columnRtl)) throw new Error("Unsupported DOCX section columns: explicit widths or RTL");
    return {...(columnGap === undefined ? {} : {columnGap, columnCount, columnSeparator, columnRtl}), ...(explicitColumns ? {columns: explicitColumns} : {})};
  });
  const hasColumns = sectionColumns.some(columns => columns.columnGap !== undefined);
  const explicitColumns = sectionColumns.some(columns => columns.columns);
  const sectionBidi = sections.length === 1 ? sections[0]?.children.find(child => child.localName === "bidi") : undefined;
  if (hasColumns) {
    for (const element of elements(root)) {
      if (element === sectionBidi) continue;
      if (explicitColumns && ["tbl", "drawing", "footnoteReference", "endnoteReference"].includes(element.localName))
        throw new Error(`Unsupported DOCX explicit columns: ${element.localName}`);
      if (element.localName === "drawing") {
        let inline = 0, blips = 0;
        for (const child of elements(element)) {
          if (child === element) continue;
          validateDocxColumnImageElement(child.localName);
          if (child.localName === "inline") inline++;
          if (child.localName === "blip" && attribute(child, "embed")) blips++;
        }
        if (inline === 1 && blips === 1) continue;
      }
      validateDocxColumnElement(element.localName, attribute(element, element.localName === "br" ? "type" : "val"));
    }
  }
  const settings = entries.get("word/settings.xml");
  const settingsElements = settings ? [...elements(parseXml(new TextDecoder().decode(settings)))] : [];
  const even = settingsElements.some(element => element.localName === "evenAndOddHeaders" && !["0", "false", "off"].includes(attribute(element, "val") ?? ""));
  const gutterAtTop = settingsElements.some(element => element.localName === "gutterAtTop" && !["0", "false", "off"].includes(attribute(element, "val") ?? ""));
  const mirrorMargins = settingsElements.some(element => element.localName === "mirrorMargins" && !["0", "false", "off"].includes(attribute(element, "val") ?? ""));
  const relBytes = entries.get("word/_rels/document.xml.rels");
  const relationships = relBytes ? [...elements(parseXml(new TextDecoder().decode(relBytes)))].filter(element => element.localName === "Relationship") : [];
  const styleBytes = entries.get("word/styles.xml"), themeBytes = entries.get("word/theme/theme1.xml");
  const styleRoot = styleBytes ? parseXml(new TextDecoder().decode(styleBytes)) : undefined;
  const styleFonts = docxStyleFonts(styleBytes, true);
  const fonts = new DocxRunFonts(styleRoot, themeBytes ? parseXml(new TextDecoder().decode(themeBytes)) : undefined, true);
  const result: DocxStories[] = [];
  // A missing section has the same page defaults as an empty sectPr.
  for (let index = 0; index < Math.max(1, sections.length); index++) {
    const children = sections[index]?.children ?? [];
    const previous = result.at(-1);
    const stories: DocxStories = {
      ...sectionColumns[index],
      balanceColumns: (sectionColumns[index]?.columnCount ?? 1) > 1
        && sections[index + 1]?.children.some(child => child.localName === "type" && attribute(child, "val") === "continuous") === true
        && !settingsElements.some(element => element.localName === "noColumnBalance" && !["0", "false", "off"].includes(attribute(element, "val") ?? "")),
      headerFontMetrics: true,
      addParaTableSpacing: settingsElements.some(element => element.localName === "doNotUseHTMLParagraphAutoSpacing" && [undefined, "1", "true", "on"].includes(attribute(element, "val"))),
      gutterAtTop,
      mirrorMargins,
      header: previous?.header ?? [], footer: previous?.footer ?? [],
      first: {...previous?.first ?? {header: [], footer: []}},
      ...(even ? {even: {...previous?.even ?? {header: [], footer: []}}} : {}),
      titlePage: children.some(element => element.localName === "titlePg" && !["0", "false", "off"].includes(attribute(element, "val") ?? "")),
      margins: {top: 72, bottom: 72, left: 72, right: 72, header: 36, footer: 36}
    };
    const references = children.filter(child => child.localName === "headerReference" || child.localName === "footerReference");
    const declarations = children.filter(element => element.localName === "pgMar");
    if (declarations.length > 1) throw new Error("Invalid duplicate DOCX page margins");
    const margin = declarations[0];
    const margins: DocxStories["margins"] = {top: 72, bottom: 72, left: 72, right: 72, header: 36, footer: 36};
    for (const name of Object.keys(margins) as (keyof DocxStories["margins"])[])
      margins[name] = docxStoryMargin(margin && attribute(margin, name), margins[name]);
    stories.margins = margins;
    stories.gutter = docxStoryMargin(margin && attribute(margin, "gutter"), 0);
    stories.rtlGutter = children.some(element => element.localName === "rtlGutter" && !["0", "false", "off"].includes(attribute(element, "val") ?? ""));
    const seen = new Set<string>();
    for (const reference of references) {
      const kind = reference.localName === "headerReference" ? "header" : "footer";
      const variant = attribute(reference, "type");
      if ((variant !== "default" && variant !== "first" && variant !== "even") || seen.has(`${kind}-${variant}`)) throw new Error(`Unsupported DOCX ${kind} variant`);
      seen.add(`${kind}-${variant}`);
      const selected = variant === "default" ? stories : stories[variant];
      if (!selected) continue;
      const id = attribute(reference, "id"), matching = relationships.filter(rel => id && attribute(rel, "Id") === id);
      if (matching.length !== 1) throw new Error(`Missing or invalid DOCX ${kind} relationship`);
      const rel = matching[0]!;
      const path = docxStoryTarget(kind, attribute(rel, "Type"), attribute(rel, "Target"), attribute(rel, "TargetMode"));
      const bytes = entries.get(path);
      if (!bytes) throw new Error(`Missing referenced DOCX ${kind}`);
      const story = parseXml(new TextDecoder().decode(bytes));
      if (story.localName !== (kind === "header" ? "hdr" : "ftr")) throw new Error(`Invalid DOCX ${kind} part`);
      const properties = docxParagraphProperties(styleRoot, story, true);
      const lines = new DocxStoryContent<Uint8Array>(width - stories.margins.left - stories.margins.right, height);
      const table = new DocxStoryTable(lines, width - stories.margins.left - stories.margins.right, height);
      let rubyId = 0;
      const visit = (element: XmlElement, style: DocxStoryStyle = {}, paragraph = story) => {
        if (kind === "header" && element.localName === "sdt") {
          const properties = element.children.filter(child => child.localName === "sdtPr");
          const contents = element.children.filter(child => child.localName === "sdtContent");
          if (properties.length !== 1 || contents.length !== 1
            || !properties[0]!.children.some(child => child.localName === "text")
            || element.children.some(child => !["sdtPr", "sdtEndPr", "sdtContent"].includes(child.localName)))
            throw new Error("Unsupported DOCX header content: sdt");
          // Header controls paint their authored runs, never metadata or widgets.
          for (const child of contents[0]!.children) {
            if (child.localName === "sdt") throw new Error("Unsupported DOCX header content: sdt");
            visit(child, style, paragraph);
          }
          return;
        }
        if (element.localName === "p") paragraph = element;
        const content = table.cell ?? lines;
        if (element.localName === "p") {
          const {spacing, tabStops, direction, alignment, indent} = properties(element), font = styleFonts(element, element);
          const lineSpacing = docxLineSpacing(spacing[2], spacing[3]);
          const before = docxParagraphSpacing(spacing[0]), after = docxParagraphSpacing(spacing[1]);
          const resolvedIndent = indent ? docxIndent(...indent) : undefined;
          content.parts.push({leftIndent: resolvedIndent?.left ?? 0, rightIndent: resolvedIndent?.right ?? 0, firstLineIndent: resolvedIndent?.firstLine ?? 0, direction, alignment: alignment === "center" || alignment === "right" || alignment === "both" || alignment === "distribute" ? alignment : "left", tabStops, ...(before === undefined ? {} : {before}), ...(after === undefined ? {} : {after}), ...(lineSpacing ? {lineSpacing} : {}), paragraphFont: {
            ...(font.size === undefined ? {} : {size: font.size}), bold: font.bold, italic: font.italic,
            sourceFontFamily: fonts.resolve(element, element).fontFamily
          }});
        }
        if (element.localName === "pPr" || element.localName === "rPr") return;
        if (element.localName === "r") {
          const inherited = styleFonts(paragraph, element);
          const fontFamily = fonts.resolve(paragraph, element).fontFamily;
          style = {ruby: style.ruby, ligatureKerning: inherited.autoKerning, characterStyle: inherited.characterStyle, combineBrackets: inherited.combineBrackets, combine: inherited.combine, fontFamilyCs: inherited.fontFamilyCs, sizeCs: inherited.sizeCs, boldCs: inherited.boldCs, italicCs: inherited.italicCs, turkishCase: inherited.turkishCase, caps: inherited.caps, smallCaps: inherited.smallCaps, border: inherited.border?.style === "thick" || inherited.border?.style === "dotDotDash" || inherited.border?.style === "dotDash" ? undefined : inherited.border, underline: inherited.underline, underlineColor: inherited.underlineColor, strike: inherited.strike, emphasis: inherited.emphasis, highlight: inherited.highlight || inherited.shading, emboss: inherited.emboss, imprint: inherited.imprint, shadow: inherited.shadow, outline: inherited.outline, horizontalScale: inherited.horizontalScale, characterSpacing: inherited.characterSpacing, fontFamily, sourceFontFamily: fontFamily, bold: inherited.bold, italic: inherited.italic, ...(inherited.size === undefined ? {} : {size: inherited.size})};
          for (const property of element.children.find(child => child.localName === "rPr")?.children ?? []) {
            if (property.localName === "position") style.position = docxRunPosition(attribute(property, "val") ?? "") || undefined;
            if (property.localName === "sz") style.size = docxRunSize(attribute(property, "val") ?? "");
            if (property.localName === "b") style.bold = !["0", "false", "off"].includes(attribute(property, "val") ?? "");
            if (property.localName === "color") style.color = docxRunColor(attribute(property, "val"), ["themeColor", "themeTint", "themeShade"].some(name => attribute(property, name) !== undefined));
          }
          if (style.ruby?.size !== undefined) style.size = style.ruby.size;
          if (style.position !== undefined) {
            style.baselineRise = docxPosition(style.position, style.size ?? 11, style.bold, style.italic, style.fontFamily).baselineRise;
          } else if (inherited.verticalAlign) {
            style.escapementSize = style.size ?? 11;
            Object.assign(style, docxScript(style.size ?? 11, inherited.verticalAlign, style.bold, style.italic, style.fontFamily, style.emphasis));
          }
        }
        if (element.localName === "ruby") {
          if (style.ruby) throw new Error("Unsupported nested DOCX ruby");
          const settings = element.children.find(child => child.localName === "rubyPr");
          const value = (name: string) => settings?.children.find(child => child.localName === name)?.attributes.find(attr => attr.localName === "val")?.value;
          const alignment = docxRubyAlignment(value("rubyAlign")), id = rubyId++;
          for (const part of element.children) if (part.localName === "rt" || part.localName === "rubyBase") {
            const annotation = part.localName === "rt", size = value(annotation ? "hps" : "hpsBaseText");
            for (const child of part.children) visit(child, {...style, ruby: {id, annotation, alignment, size: size === undefined ? undefined : docxRunSize(size)}}, paragraph);
          }
          return;
        }
        if (element.localName === "drawing") {
          const drawing = [...elements(element)];
          if (drawing.filter(item => item.localName === "inline").length !== 1 || drawing.filter(item => item.localName === "blip").length !== 1)
            throw new Error("Unsupported DOCX header/footer image: expected one inline picture");
          for (const item of drawing) validateDocxStoryImageElement(item.localName, name => attribute(item, name), true);
          const transforms = drawing.filter(item => item.localName === "xfrm");
          if (transforms.length > 1) throw new Error("Unsupported DOCX image rotation: multiple transforms");
          const rotation = docxImageRotation(transforms[0] && attribute(transforms[0], "rot"));
          const blip = drawing.find(item => item.localName === "blip"), id = blip && attribute(blip, "embed");
          const extent = drawing.find(item => item.localName === "extent");
          const inline = drawing.find(item => item.localName === "inline")!;
          const margins = {
            left: attribute(inline, "distL") === undefined ? docxDefaultInlineDistance : 0,
            right: attribute(inline, "distR") === undefined ? docxDefaultInlineDistance : 0
          };
          const relPath = path.slice(0, path.lastIndexOf("/") + 1) + "_rels/" + path.slice(path.lastIndexOf("/") + 1) + ".rels";
          const relBytes = entries.get(relPath);
          const matches = relBytes ? [...elements(parseXml(new TextDecoder().decode(relBytes)))].filter(item => item.localName === "Relationship" && id && attribute(item, "Id") === id) : [];
          if (matches.length !== 1) throw new Error(`Missing or invalid DOCX ${kind} image relationship`);
          const rel = matches[0]!;
          const target = docxStoryTarget("image", attribute(rel, "Type"), attribute(rel, "Target"), attribute(rel, "TargetMode"), path);
          const image = entries.get(target);
          if (!image) throw new Error(`Missing referenced DOCX ${kind} image`);
          const properties = drawing.find(item => item.localName === "docPr");
          const title = properties && attribute(properties, "title"), description = properties && attribute(properties, "descr");
          content.addImage(docxColorReplacementImage(docxDuotoneImage(image, blip), blip), docxImageDimension(extent && attribute(extent, "cx"), 432), docxImageDimension(extent && attribute(extent, "cy"), 226.8), title ? new TextEncoder().encode(title) : undefined, description ? new TextEncoder().encode(description) : undefined, undefined, undefined, margins, undefined, false, false, undefined, rotation);
          return;
        }
        if (element.localName === "t") { content.add(element.text, style); return; }
        if (element.localName === "noBreakHyphen") { content.add("\u2011", style); return; }
        if (element.localName === "softHyphen") { content.add("\u00ad", style); return; }
        if (element.localName === "fldSimple") {
          content.marker("begin", style);
          content.instruction(attribute(element, "instr") ?? "");
          content.marker("separate");
          for (const child of element.children) visit(child, style, paragraph);
          content.marker("end");
          return;
        }
        if (element.localName === "fldChar") { content.marker(attribute(element, "fldCharType"), style); return; }
        if (element.localName === "instrText") { content.instruction(element.text); return; }
        if (element.localName === "br" || element.localName === "cr") {
          if (attribute(element, "type") && attribute(element, "type") !== "textWrapping") throw new Error(`Unsupported DOCX ${kind} break`);
          content.add("\n", style); return;
        }
        if (element.localName === "tab") { content.add("\t", style); return; }
        if (!table.open(element.localName, attribute(element, "w"), attribute(element, "type")) && !["hdr", "ftr", "p", "r", "bookmarkStart", "bookmarkEnd", "proofErr"].includes(element.localName))
          throw new Error(`Unsupported DOCX ${kind} content: ${element.localName}`);
        for (const child of element.children) visit(child, style, paragraph);
        if (element.localName === "p") content.endLine();
        table.close(element.localName);
      };
      visit(story); lines.finish(); selected[kind] = lines.parts;
    }
    for (const page of [1, 2, 3]) docxStoryLayout(width, height, stories, page);
    result.push(stories);
  }
  return result;
}

/** Story pictures share the text baseline; floating placement and effects need their own layout. */
export function validateDocxStoryImageElement(name: string, value: (name: string) => string | undefined, allowRotation = false): void {
  if (["anchor", "tile"].includes(name) ||
      name === "xfrm" && (allowRotation ? ["flipH", "flipV"] : ["rot", "flipH", "flipV"]).some(name => ![undefined, "0", "false", "off"].includes(value(name))) ||
      ["srcRect", "fillRect"].includes(name) && ["l", "t", "r", "b"].some(name => ![undefined, "0"].includes(value(name))))
    throw new Error("Unsupported DOCX header/footer image placement or effect");
}

/** GraphicImport keeps the original horizontal slot for negative signed angles. */
function storyImageMargins(width: number, height: number, rotation: number, margins: RetainedImage["margins"]): RetainedImage["margins"] {
  const bounds = docxInlineImageMargins(width, height, rotation, margins ?? {left: 0, right: 0});
  return rotation < 0 ? {...bounds, left: margins?.left ?? 0, right: margins?.right ?? 0} : bounds;
}
