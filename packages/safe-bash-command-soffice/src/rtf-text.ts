import {docxTextAlignments, type DocxTextAlignment} from "./docx-text-alignment.js";
import {docxPageNumberFormats} from "./docx-page-size.js";
import {noRunBorder, packRunBorder, unpackRunBorder} from "./docx-run-border.js";
import {rtfLanguages} from "./rtf-languages.js";
import {formatCounter, formatDocxCounter} from "./retained-docx-numbering.js";
import type {RtfList, RtfListLevel} from "./rtf-lists.js";
import {formatNoteCounter} from "./docx-footnotes.js";
import type {DocxRuby} from "./docx-ruby.js";
import {rtfRubyInstruction} from "./rtf-ruby.js";
import type { DocxLineSpacing } from "./docx-line-spacing.js";
import { docxBodyField, docxFieldWords, docxPageInstruction, docxSequenceFormulaInstruction, docxSequenceInstruction, type DocxDocumentField } from "./docx-body-fields.js";
import { docxFontFamilies, docxRunFont } from "./docx-run-font.js";

export interface RtfNoteStyle {
  font: number; size: number; bold: boolean; italic: boolean; script: number; autoKerning: boolean;
  before: number; after: number; lineSpacing: DocxLineSpacing | undefined;
}

/** The RTF compatibility grammar requests bytes and group state from its caller. */
export type RtfCommentDestination = "annotation" | "atnauthor" | "atnid" | "atndate" | "atnref" | "atrfstart" | "atrfend";

export type RtfTextStep =
  | {readonly kind: "html-auto-spacing"}
  | {readonly kind: "track-revisions"}
  | {readonly kind: "revision-author"; readonly index: number; readonly value: string; readonly end: boolean}
  | {readonly kind: "sequence"; readonly name: string; readonly restart?: number; readonly repeat?: boolean}
  | {readonly kind: "page-reference"; readonly target: string}
  | {readonly kind: "reference-scan"; readonly step: RtfTextStep}
  | {readonly kind: "reference-source"; readonly value: string}
  | {readonly kind: "reference-ready"}
  | {readonly kind: "reference-length"; readonly name: string}
  | {readonly kind: "reference-character"; readonly index: number}
  | {readonly kind: "bookmark-text"; readonly value: string}
  | {readonly kind: "bookmark-end"; readonly start: boolean}
  | {readonly kind: "comment-destination"; readonly destination: RtfCommentDestination; readonly active: boolean}
  | {readonly kind: "comment-text"; readonly value: string}
  | {readonly kind: "comment-paragraph"}
  | {readonly kind: "comment-date"; readonly value: string}
  | { readonly kind: "footnote-start"; readonly id: number; readonly noteKind: "footnote" | "endnote"; readonly anchor?: RtfNoteStyle; readonly label?: string }
  | { readonly kind: "footnote-text"; readonly value: string; readonly style?: RtfNoteStyle; readonly marker?: boolean }
  | { readonly kind: "footnote-paragraph" }
  | { readonly kind: "footnote-end" }
  | { readonly kind: "read"; readonly position: number }
  | { readonly kind: "list-read"; readonly index: number }
  | { readonly kind: "list-write"; readonly index: number; readonly value: number }
  | { readonly kind: "group-read"; readonly index: number }
  | { readonly kind: "group-write"; readonly index: number; readonly value: number }
  | { readonly kind: "tab-group"; readonly active: boolean }
  | { readonly kind: "tab-content" }
  | { readonly kind: "tab-control"; readonly control: "tx" | "tqc" | "tqr" | "tqdec" | "tldot" | "tlul" | "tlth" | "tlhyph" | "tlmdot" | "pard" | "intbl"; readonly value?: number }
  | { readonly kind: "style-definition"; readonly family: "paragraph" | "character"; readonly index: number; readonly name?: string; readonly next?: number; readonly alignment?: "left" | "center" | "right" | "both" | "distribute"; readonly basedOn?: number; readonly font?: number; readonly size?: number; readonly color?: number; readonly bold?: boolean; readonly italic?: boolean; readonly autoKerning?: boolean }
  | { readonly kind: "paragraph-style-select"; readonly index: number }
  | { readonly kind: "style-read"; readonly family: "paragraph" | "character"; readonly index: number; readonly property: "bold" | "basedOn" }
  | { readonly kind: "dropdown-text"; readonly value: string }
  | { readonly kind: "dropdown-entry-end" }
  | { readonly kind: "dropdown-end"; readonly index: number; readonly selection: number; readonly valid: boolean }
  | { readonly kind: "document-field"; readonly field: Extract<DocxDocumentField, {name: "bibliography-mark" | "bookmark-ref"}> }
  | { readonly kind: "uri-text"; readonly value: string }
  | { readonly kind: "uri-end"; readonly index: number; readonly valid: boolean }
  | { readonly kind: "picture"; readonly format: "png" | "jpeg"; readonly position: number; readonly length: number; readonly binary: boolean; readonly width: number; readonly height: number; readonly scaleX: number; readonly scaleY: number; readonly crop: readonly [number, number, number, number] }
  | { readonly kind: "section-end" }
  | { readonly kind: "section-start"; readonly type: "oddPage" | "evenPage" | undefined }
  | { readonly kind: "page-break" | "column-break" }
  | { readonly kind: "page-number-start"; readonly value: number }
  | { readonly kind: "default-tab-stop"; readonly value: number }
  | { readonly kind: "page-size"; readonly value: { width: number; height: number; orientation: "portrait" | "landscape"; pageNumberFormat: string; columnCount: number; columnSeparator: boolean; columnGap: number; columnGaps: readonly number[]; columnWidths: readonly number[] } }
  | { readonly kind: "row-start" | "cell-end" | "row-end" }
  | { readonly kind: "cell-edge"; readonly value: number }
  | { readonly kind: "header" | "footer"; readonly active: boolean }
  | { readonly kind: "margin"; readonly side: "left" | "right" | "top" | "bottom" | "header" | "footer"; readonly value: number }
  | { readonly kind: "font-exists"; readonly index: number }
  | { readonly kind: "font-write"; readonly index: number; readonly value: number; readonly name: string }
  | { readonly kind: "color-write"; readonly index: number; readonly value: number }
  | { readonly kind: "color-read"; readonly index: number }
  | { readonly kind: "text"; readonly characterStyle?: number | undefined; readonly characterBoldReset?: boolean | undefined; readonly boldReset?: boolean | undefined; readonly border: number; readonly trackedChange?: {kind: "insertion" | "deletion"; id: number; author: number; date: number}; readonly languageId: number; readonly languageAsianId: number; readonly languageCsId: number; readonly listLabel?: boolean; readonly list?: RtfList | undefined; readonly ruby?: DocxRuby | undefined; readonly dropdown?: number; readonly lineSpacing: DocxLineSpacing | undefined; readonly contextualSpacing?: boolean; readonly before: number; readonly beforeAuto?: boolean | undefined; readonly after: number; readonly afterAuto?: boolean | undefined; readonly paragraphEnd: boolean; readonly paragraphBorders?: number; readonly paragraphBorderWidths?: readonly number[]; readonly paragraphBorderSpaces?: readonly number[]; readonly paragraphBorderColors?: readonly number[]; readonly paragraphFill?: number; readonly paragraphMarkHidden?: boolean; readonly outlineLevel: number; readonly pageBreakBefore: boolean; readonly keepLines: boolean; readonly keepNext: boolean; readonly widowControl: boolean; readonly textAlignment?: DocxTextAlignment | undefined; readonly leftIndent: number; readonly rightIndent: number; readonly firstLineIndent: number; readonly uri: number; readonly sequenceField?: Extract<DocxDocumentField, {name: "sequence"}> | undefined; readonly formField?: Extract<DocxDocumentField, {name: "form-text" | "form-checkbox"}> | undefined; readonly pageReference?: {id: number; target: string} | undefined; readonly pageField?: "PAGE" | "NUMPAGES" | undefined; readonly pageFieldFormat?: string | undefined; readonly direction: "ltr" | "rtl"; readonly alignment: "left" | "center" | "right" | "both" | "distribute" | undefined; readonly color: number; readonly autoColor: boolean; readonly highlight: number; readonly shading: number; readonly font: number; readonly fontCs: number; readonly value: string; readonly expandedSpace?: boolean; readonly autoKerning: boolean; readonly characterSpacing: number | undefined; readonly horizontalScale?: number | undefined; readonly hidden?: boolean | undefined; readonly smallCaps?: boolean | undefined; readonly caps?: boolean | undefined; readonly outline?: boolean | undefined; readonly shadow?: boolean | undefined; readonly bold: boolean; readonly boldCs: boolean; readonly italicCs: boolean; readonly italic: boolean; readonly imprint?: boolean | undefined; readonly strike: boolean | "double"; readonly underline: number; readonly script: number; readonly size: number; readonly sizeCs: number; readonly baselineRise: number; readonly position?: number | undefined };
const groupSize = 51;
const latin1 = new TextDecoder("windows-1252").decode(Uint8Array.from({ length: 256 }, (_, index) => index));
const letter = (byte: number | undefined): boolean => byte !== undefined && (byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122);
const digit = (byte: number | undefined): boolean => byte !== undefined && byte >= 48 && byte <= 57;
const hex = (byte: number | undefined): number => byte === undefined ? -1 : "0123456789abcdef".indexOf(String.fromCharCode(byte).toLowerCase());

export function* rtfTextSteps(size: number, pdf = false, editable?: "docx" | "odt", txt = false, html = false): Generator<RtfTextStep, void, number | undefined> {
  let characterStyle: number | undefined, characterBoldReset = false, inheritedCharacterBold = false;
  let boldReset = false, hasParagraphStyles = false;
  let inheritedBold = false, paragraphStyleCount = 0, characterStyleCount = 0;
  let referenceScanned = false;
  let referenceField = 0, referenceTarget = "";
  let revisionTableDepth = 0, revisionAuthorIndex = 0, revisionAuthorText = "";
  let revisionId = 0, revisionCount = 0, revisionAuthor = 0, revisionDate = 0;
  let bookmarkDepth = 0, bookmarkStart = false, bookmarkText = "";
  let annotationDepth = 0, commentDepth = 0, commentDestination: RtfCommentDestination = "annotation", commentText = "";
  function* flushComment(): Generator<RtfTextStep, void, number | undefined> {
    if (commentText) {yield {kind: "comment-text", value: commentText}; commentText = "";}
  }
  let position = 0, depth = 0, hidden = false, bold = false, italic = false, strikeState = 0, underline = 0, script = 0, textPosition = 0, fontSize = 24, font = 0, defaultFont = 0, fontTableDepth = 0, fontName = "", fontClass = 0;
  // The implicit CTL face is independent of DEFF and restored by PLAIN.
  let fontSizeCs = 24, languageCsId = 0;
  let fontCs = -1, complexRun = false, boldCs = false, italicCs = false;
  // Zero means no highlight; RGB + 1 keeps black distinct in retained storage.
  let languageAsianId = 0, defaultLanguageAsian = 0;
  let languageId = 0, defaultLanguage = 0, languageRun = 0;
  let runHidden: boolean | undefined;
  let smallCaps: boolean | undefined;
  let outline: boolean | undefined;
  let imprint: boolean | undefined;
  // Shading: 0 is absent, 1 is explicit transparent, RGB + 2 is a solid fill.
  let shading = 0, highlight = 0, autoKerning = true;
  let characterSpacing: number | undefined;
  let horizontalScale: number | undefined;
  let caps: boolean | undefined;
  let shadow: boolean | undefined;
  let longerSpaceSequence = true, generatorDepth = 0, generatorPrefix = "";
  let textAlignment: DocxTextAlignment | undefined;
  let outlineLevel = 0;
  let bodyStarted = false, pageBreakBefore = false;
  let lineSpace = 0, lineMultiple = false, keepLines = false, keepNext = false, widowControl = false;
  // Zero is automatic; RGB + 1 preserves explicit black in the scoped state.
  let color = 0, colorTableDepth = 0, colorIndex = 0, red = 0, green = 0, blue = 0;
  let characterBorder = 0;
  let paragraphFill = 0, paragraphBorders = 0, borderEdge = 0;
  const paragraphBorderWidths = [8, 8, 8, 8];
  const paragraphBorderSpaces = [0, 0, 0, 0];
  let paragraphBorderColors = [0, 0, 0, 0];
  let leftIndent = 0, firstLineIndent = 0, rightIndent = 0;
  let unicodeFallback = 1, skip = 0, storyDepth = 0;
  let noteDepth = 0, noteCount = 0, noteStarted = false, endnote = false, noteText = "", noteParagraphs = 0;
  let footnoteCount = 0, endnoteCount = 0, noteLabel = "";
  let textNoteAutomatic = false;
  let noteAnchor: RtfNoteStyle | undefined, noteStyle: RtfNoteStyle | undefined;
  const currentNoteStyle = (): RtfNoteStyle => ({font, size: fontSize / 2, bold, italic, script, autoKerning, before, after,
    lineSpacing: lineSpace ? {line: Math.abs(lineSpace), rule: lineMultiple ? "auto" : lineSpace < 0 ? "exact" : "atLeast"} : undefined});
  function* startNote(): Generator<RtfTextStep, void, number | undefined> {
    if (!noteStarted) {
      if (pdf || txt || html) noteLabel = endnote ? formatNoteCounter(++endnoteCount, "lowerRoman") : String(++footnoteCount);
      if (!txt) yield {kind: "footnote-start", id: ++noteCount, noteKind: endnote ? "endnote" : "footnote", ...(noteAnchor ? {anchor: noteAnchor, label: noteLabel} : html ? {label: noteLabel} : {})};
      noteStarted = true;
    }
  }
  function* flushNote(): Generator<RtfTextStep, void, number | undefined> {
    if (noteText) { yield {kind: "footnote-text", value: noteText, ...(noteStyle ? {style: noteStyle} : {})}; noteText = ""; }
  }
  let before = 0, after = 0, contextualSpacing = false;
  let beforeAuto: boolean | undefined, afterAuto: boolean | undefined;
  // Keep explicit QL distinct: RTL DOCX writes it as JC right, while omitted JC stays omitted.
  let direction: "ltr" | "rtl" = "ltr";
  let alignment: "left" | "center" | "right" | "both" | "distribute" | undefined;
  let fieldDepth = 0, instructionDepth = 0, instruction = "", rubyInstruction = "";
  let formFieldDepth = 0, formFieldType = -1, formFieldResult = 0;
  let inRow = false;
  let storyKind: "header" | "footer" = "header";
  let width = 612, height = 792, landscape = false, columnCount = 1, columnGap = 36, selectedColumn = 0;
  let columnGaps: number[] = [], columnWidths: number[] = [], columnSeparator = false;
  // PAPERW/PAPERH update both lifetimes; PGWSXN/PGHSXN last until SECTD.
  let defaultWidth = width, defaultHeight = height, defaultLandscape = landscape;
  const defaultMargins = {left: 72, right: 72, top: 72, bottom: 72};
  let defaultTabStop: number | undefined = 36;
  let fieldCount = 0, field = 0, uri = 0, uriInstructionDepth = 0;
  let instructionState: "keyword" | "space" | "target" | "switch" | "local-space" | "quoted" | "unquoted" | "done" | "invalid" = "keyword";
  let keywordLength = 0, escaped = false, uriText = "", citationInstruction = "";
  let localTarget = false, hasTarget = false;
  let entryDepth = 0, entryText = "", entryCount = 0, dropdownField = 0;
  function* flushEntry(): Generator<RtfTextStep, void, number | undefined> {
    if (entryText) { yield {kind: "dropdown-text", value: entryText}; entryText = ""; }
  }
  function* instructionText(value: string): Generator<RtfTextStep, void, number | undefined> {
    // Match the existing bounded DOCX field grammar; oversized instructions stay opaque.
    if (citationInstruction.length <= 256) citationInstruction += value;
    if ((pdf || editable === "docx" || editable === "odt" || txt) && rubyInstruction.length <= 65536) rubyInstruction += value;
    const whitespace = value.trim().length === 0;
    if (instructionState === "keyword") {
      if (!keywordLength && whitespace) return;
      if (value.toUpperCase() !== "HYPERLINK"[keywordLength++]) instructionState = "invalid";
      else if (keywordLength === 9) instructionState = "space";
      return;
    }
    if (instructionState === "space") { instructionState = whitespace ? "target" : "invalid"; return; }
    if (instructionState === "done" && !hasTarget && !localTarget) {
      if (whitespace) return;
      instructionState = value === "\\" ? "switch" : "invalid"; return;
    }
    if (instructionState === "switch") { instructionState = value === "l" ? "local-space" : "invalid"; return; }
    if (instructionState === "local-space") {
      instructionState = whitespace ? "target" : "invalid";
      localTarget = true; uriText = "#"; return;
    }
    if (instructionState === "target") {
      if (whitespace) return;
      if (value === "\\") { instructionState = localTarget ? "invalid" : "switch"; return; }
      instructionState = value === '"' ? "quoted" : "unquoted";
      if (instructionState === "quoted") return;
    }
    if (instructionState !== "quoted" && instructionState !== "unquoted") return;
    // RTF decoding already removed the transport escapes. Field escapes only
    // protect a quote from closing the target; their backslashes remain in it.
    if (!escaped && (instructionState === "quoted" ? value === '"' : whitespace)) { instructionState = "done"; return; }
    escaped = !escaped && value === "\\";
    uriText += value; hasTarget = true;
    const unit = value.charCodeAt(value.length - 1);
    if (uriText.length >= 1024) {
      const end = uriText.length - (unit >= 0xd800 && unit <= 0xdbff ? 1 : 0);
      yield {kind: "uri-text", value: localTarget ? uriText.slice(0, end) : encodeURI(uriText.slice(0, end)).replaceAll("%25", "%")}; uriText = uriText.slice(end);
    }
  }
  function* finishUri(): Generator<RtfTextStep, void, number | undefined> {
    if (pdf || editable !== undefined) {
      const valid = citationInstruction.trim().toUpperCase() === "FORMDROPDOWN" && formFieldType === 2 && Number.isSafeInteger(formFieldResult) && formFieldResult >= 0 && formFieldResult < entryCount;
      yield {kind: "dropdown-end", index: field, selection: formFieldResult, valid};
      dropdownField = valid ? field : 0;
    }
    if ((pdf || editable || txt) && !storyDepth && !inRow && citationInstruction.length <= 256) {
      const words = docxFieldWords(citationInstruction);
      const target = words[1]?.startsWith('"') && words[1]?.endsWith('"') ? words[1].slice(1, -1) : words[1];
      if (words[0]?.toUpperCase() === "PAGEREF" && target && !target.includes('"') && !target.includes("\\") &&
          (words.length === 2 || words.length === 3 && words[2]?.toLowerCase() === "\\h")) {
        pageReference = {id: field, target};
        const page = yield {kind: "page-reference", target};
        referenceValue = page === 0 ? "Error: Reference source not found" : String(page ?? 1);
      }
    }
    if ((pdf || editable) && !storyDepth && !inRow) {
      const words = docxFieldWords(citationInstruction), next = words.indexOf("\\n", 2);
      if (next >= 0) words.splice(next, 1);
      const normalized = words.join(" ");
      const counter = docxSequenceFormulaInstruction(normalized);
      const formula = counter?.formula, name = counter?.sequence ?? docxSequenceInstruction(normalized);
      const increment = formula === undefined || formula === `${name}+1`;
      if (name && (next < 0 || increment)) {
        sequenceField = {name: "sequence", id: field, fixed: false, sequence: name, ...counter};
        if (pdf) {
          const value = (yield {kind: "sequence", name, ...(formula === name ? {repeat: true} : increment ? {} : {restart: Number(formula)})}) ?? 1;
          if (!Number.isSafeInteger(value)) throw new Error("Unsupported RTF sequence value");
          const format = sequenceField.numberFormat;
          sequenceValue = format ? value <= 0 ? "" : formatCounter(value, format === "I" ? "upperRoman" : format === "i" ? "lowerRoman" : format === "A" ? "upperLetter" : "lowerLetter") : String(value);
        }
      }
    }
    if (docxBodyField(citationInstruction) === "CITATION")
      yield {kind: "document-field", field: {name: "bibliography-mark", id: field, fixed: false, identifier: citationInstruction}};
    const target = rtfReferenceInstruction(citationInstruction);
    if (target !== undefined && !storyDepth && !inRow) {
      referenceField = field; referenceTarget = target;
      yield {kind: "document-field", field: {name: "bookmark-ref", id: field, fixed: false, target}};
      if (pdf) {uriText = "#" + target; localTarget = hasTarget = true; instructionState = "done";}
    }
    if (uriText) yield {kind: "uri-text", value: localTarget ? uriText : encodeURI(uriText).replaceAll("%25", "%")};
    yield {kind: "uri-end", index: field, valid: (instructionState === "done" || instructionState === "unquoted") && (!localTarget || hasTarget)};
  }
  let styleRun = "";
  let stylesheetDepth = 0, styleDefinition: Extract<RtfTextStep, {kind: "style-definition"}> | undefined;
  let picture: {depth: number; format: "png" | "jpeg" | undefined; position: number; end: number; binary: boolean; width: number; height: number; scaleX: number; scaleY: number; crop: [number, number, number, number]} | undefined;
  let sequenceField: Extract<DocxDocumentField, {name: "sequence"}> | undefined, sequenceValue = "1";
  let resultDepth = 0, resultEmitted = false;
  let resultField: "SEQ" | "PAGE" | "NUMPAGES" | "FORMTEXT" | "FORMCHECKBOX" | "PAGEREF" | "REF" = "PAGE";
  let resultChecked = false;
  let resultPageFormat: string | undefined;
  let pageReference: {id: number; target: string} | undefined, referenceValue = "1";
  // Definitions, overrides, counters and scoped selection live in caller storage.
  let listTableDepth = 0, overrideTableDepth = 0, listDepth = 0, overrideDepth = 0;
  let listId = 0, listStart = 1, listFormat = 0, listLevelDepth = 0, overrideId = 0;
  let listLevels: RtfListLevel[] = [];
  let overrideStart = 0, listFont: number | undefined, listSize: number | undefined, listBold: boolean | undefined, listItalic: boolean | undefined, listStrike: boolean | undefined;
  let listLegal = false, listFollow = 0, listAlignment = 0;
  let listFirstLine: number | undefined, listLeft: number | undefined;
  let listSelection = 0, listLevel = 0, paragraphStart = true;
  let legacyDepth = 0, legacyBody = false, legacyDecimal = false, legacyBullet = false, legacySelected = 0;
  let bulletId = 1, bulletText = "", bulletFont: number | undefined;
  let legacyFont: number | undefined;
  let legacyStart = 1;
  let legacyAffixDepth = 0, legacySuffix = false, legacyBefore = "";
  let legacyAfter: string | undefined;
  let paragraphList: RtfList | undefined;
  let levelTextDepth = 0, levelText = "", listText = "";
  let pageNumberFormat = "decimal";
  let pendingSection = false;
  let sectionType: "nextPage" | "oddPage" | "evenPage" | "continuous" = "nextPage";
  function* startSection(): Generator<RtfTextStep, void, number | undefined> {
    // The incoming section controls follow SECT; apply them when its body starts.
    if (!storyDepth && !noteDepth && pendingSection) {
      pendingSection = false;
      if (sectionType !== "continuous" && (pdf || editable)) yield {kind: "section-start", type: sectionType === "nextPage" ? undefined : sectionType};
    }
  }
  let pending: Extract<RtfTextStep, { kind: "text" }> | undefined;
  let pendingSpace: Extract<RtfTextStep, {kind: "text"}> | undefined;
  function* finishSpace(): Generator<RtfTextStep, void, number | undefined> {
    if (pendingSpace) { yield pendingSpace; pendingSpace = undefined; }
  }
  function* text(value: string, pageField?: "PAGE" | "NUMPAGES", paragraphEnd = false, dropdown?: number, ruby?: DocxRuby): Generator<RtfTextStep, void, number | undefined> {
    if (stylesheetDepth) {
      if (!styleDefinition || depth !== stylesheetDepth + 1) return;
      const name = (styleDefinition.name ?? "") + value.split(";")[0];
      if (name.length > 1024) throw new Error("Unsupported RTF style name: more than 1024 characters");
      styleDefinition = {...styleDefinition, name};
      return;
    }
    if (revisionTableDepth) {
      for (const char of value) {
        if (char === ";") {
          yield {kind: "revision-author", index: revisionAuthorIndex++, value: revisionAuthorText, end: true};
          revisionAuthorText = "";
        } else {
          revisionAuthorText += char;
          const unit = revisionAuthorText.charCodeAt(revisionAuthorText.length - 1);
          if (revisionAuthorText.length >= 1024 && !(unit >= 0xd800 && unit <= 0xdbff)) {
            yield {kind: "revision-author", index: revisionAuthorIndex, value: revisionAuthorText, end: false};
            revisionAuthorText = "";
          }
        }
      }
      return;
    }
    if (bookmarkDepth) {
      bookmarkText += value;
      const unit = bookmarkText.charCodeAt(bookmarkText.length - 1);
      if (bookmarkText.length >= 1024 && !(unit >= 0xd800 && unit <= 0xdbff)) {
        yield {kind: "bookmark-text", value: bookmarkText}; bookmarkText = "";
      }
      return;
    }
    if (legacyAffixDepth) {
      // Share the bounded list-level label record, including its numeric placeholder.
      if (legacyBefore.length + (legacyAfter?.length ?? 0) + value.length + 1 > 255) throw new RangeError("RTF list label exceeds 255 characters");
      if (legacySuffix) legacyAfter = (legacyAfter ?? "") + value; else legacyBefore += value;
      return;
    }
    if (levelTextDepth) {
      // RTF leveltext has a one-byte length, followed by the label and terminator.
      if (levelText.length + value.length > 257) throw new RangeError("RTF list label exceeds 255 characters");
      levelText += value;
      return;
    }
    if (commentDepth && commentDestination === "atndate") {if (commentText.length <= 64) commentText += value; return;}
    if (annotationDepth || commentDepth) {
      if (paragraphEnd && !commentDepth) {yield* flushComment(); yield {kind: "comment-paragraph"}; return;}
      commentText += value;
      const unit = commentText.charCodeAt(commentText.length - 1);
      if (commentText.length >= 1024 && !(unit >= 0xd800 && unit <= 0xdbff)) yield* flushComment();
      return;
    }
    if (formFieldDepth) {
      if (entryDepth) {
        entryText += value;
        const unit = value.charCodeAt(value.length - 1);
        if (entryText.length >= 1024 && !(unit >= 0xd800 && unit <= 0xdbff)) yield* flushEntry();
      }
      return;
    }
    if (uriInstructionDepth) { if (instructionDepth && instruction.length < 128) instruction += value; yield* instructionText(value); return; }
    if (noteDepth) {
      if (txt) return;
      yield* startNote();
      if (paragraphEnd) { yield* flushNote(); noteParagraphs++; return; }
      while (noteParagraphs) { yield {kind: "footnote-paragraph"}; noteParagraphs--; }
      if (pdf && !noteText) noteStyle = currentNoteStyle();
      noteText += value;
      const unit = noteText.charCodeAt(noteText.length - 1);
      if (noteText.length >= 1024 && !(unit >= 0xd800 && unit <= 0xdbff)) yield* flushNote();
      return;
    }
    if (resultDepth && resultField !== "FORMTEXT" && (resultField !== "SEQ" || pdf)) {
      if (resultEmitted) return;
      resultEmitted = true;
      if (resultField === "REF") {
        if (!referenceScanned) {
          // Forward references use source text, independently of PDF replacements.
          const scan = rtfTextSteps(size, false, "docx");
          let item = scan.next(), value = "";
          while (!item.done) {
            const part = item.value;
            if (part.kind === "text") {value += part.value; item = scan.next();}
            else {
              if ((part.kind === "bookmark-text" || part.kind === "bookmark-end") && value) {
                yield {kind: "reference-source", value}; value = "";
              }
              item = scan.next(yield {kind: "reference-scan", step: part});
            }
            if (value.length >= 1024) {yield {kind: "reference-source", value}; value = "";}
          }
          if (value) yield {kind: "reference-source", value};
          yield {kind: "reference-ready"}; referenceScanned = true;
        }
        const length = (yield {kind: "reference-length", name: referenceTarget}) ?? -1;
        const depth = resultDepth; resultDepth = 0;
        if (length < 0) yield* text("Error: Reference source not found.");
        else for (let index = 0; index < length; index++)
          yield* text(String.fromCharCode((yield {kind: "reference-character", index})!));
        resultDepth = depth;
        return;
      }
      value = resultField === "SEQ" ? sequenceValue : resultField === "PAGEREF" ? referenceValue : resultField === "FORMCHECKBOX" ? pdf ? "\ufffc" : "" : "1";
      pageField = resultField === "SEQ" || resultField === "FORMCHECKBOX" || resultField === "PAGEREF" ? undefined : resultField;
    }
    if (!storyDepth && defaultTabStop !== undefined) {
      yield {kind: "default-tab-stop", value: defaultTabStop};
      defaultTabStop = undefined;
    }
    yield* startSection();
    if (!storyDepth) bodyStarted = true;
    let label = "";
    if (!storyDepth && paragraphStart) {
      paragraphStart = false; paragraphList = undefined;
      // Each list reserves a bounded record: header plus nine 266-slot levels.
      // Override and scoped-selection slots remain separate from definition data.
      const id = legacySelected || (listSelection ? (yield {kind: "list-read", index: listSelection * 4096 + 1}) ?? 0 : 0);
      const count = id ? (yield {kind: "list-read", index: id * 4096}) ?? 0 : 0;
      if (listLevel < count) {
        const levels: RtfListLevel[] = [], numbers: number[] = [];
        for (let index = 0; index < count; index++) {
          const row = id * 4096 + 8 + index * 266;
          let start = (yield {kind: "list-read", index: row})!;
          const next = yield {kind: "list-read", index: row + 2};
          // The first used override seeds the definition; later overrides continue it.
          if (!legacySelected && index === 0 && listLevel === 0 && next === undefined) {
            const override = (yield {kind: "list-read", index: listSelection * 4096 + 6}) ?? 0;
            if (override) {
              start = override - 1;
              yield {kind: "list-write", index: row, value: start};
            }
          }
          const format = (yield {kind: "list-read", index: row + 1})!;
          const length = (yield {kind: "list-read", index: row + 3})!;
          let text = "";
          for (let char = 0; char < length; char++) text += String.fromCharCode((yield {kind: "list-read", index: row + 4 + char})!);
          const labelFont = yield {kind: "list-read", index: row + 259};
          const labelSize = yield {kind: "list-read", index: row + 260};
          const isLegal = (yield {kind: "list-read", index: row + 261}) === 1;
          const labelStyle = (yield {kind: "list-read", index: row + 262}) ?? 0;
          const layout = (yield {kind: "list-read", index: row + 263}) ?? 0;
          const firstLine = (yield {kind: "list-read", index: row + 264}) ?? 0;
          const left = (yield {kind: "list-read", index: row + 265}) ?? 0;
          levels.push({start, format, text, follow: layout & 3, alignment: layout >> 2, isLegal, leftIndent: left ? Math.floor((left - 1) / 2) * ((left - 1) % 2 ? -1 : 1) : undefined, firstLineIndent: firstLine ? Math.floor((firstLine - 1) / 2) * ((firstLine - 1) % 2 ? -1 : 1) : undefined, bold: labelStyle & 3 ? (labelStyle & 3) === 2 : undefined, italic: labelStyle & 12 ? (labelStyle & 12) === 8 : undefined, strike: labelStyle & 48 ? (labelStyle & 48) === 32 : undefined, font: labelFont ? labelFont - 1 : undefined, size: labelSize ? labelSize / 2 : undefined});
          numbers.push(index === listLevel ? next ?? start : next === undefined ? start : next - 1);
        }
        const number = numbers[listLevel]!;
        if (number > 2147483647) throw new RangeError("RTF list counter exceeds numbering range");
        paragraphList = {id, level: listLevel, number, levels};
        yield {kind: "list-write", index: id * 4096 + 8 + listLevel * 266 + 2, value: number + 1};
        for (let child = listLevel + 1; child < count; child++)
          yield {kind: "list-write", index: id * 4096 + 8 + child * 266 + 2, value: levels[child]!.start};
        if (pdf || txt) {
          let marker = "";
          for (const char of levels[listLevel]!.text) {
            const ancestor = char.charCodeAt(0), format = levels[listLevel]!.isLegal ? 0 : levels[ancestor]?.format;
            const part = ancestor >= 9 ? char : formatDocxCounter(numbers[ancestor] ?? 0, format === 1 ? "upperRoman" : format === 4 ? "lowerLetter" : "decimal");
            if (marker.length + part.length > 16384) throw new RangeError("RTF list marker exceeds 16384 characters");
            marker += part;
          }
          label = `${txt ? "    ".repeat(listLevel + 1) : ""}${marker}${levels[listLevel]!.follow === 2 ? "" : levels[listLevel]!.follow === 1 || txt ? " " : "\t"}`;
        }
      }
    }
    // Hidden characters remain authored text in editable/TXT output. Paragraph marks have separate visibility.
    if (pdf && runHidden) return;
    const unit = value.charCodeAt(0);
    // Paragraph tab metadata starts at the lexical character, before surrogate assembly.
    if (unit >= 0xd800 && unit <= 0xdbff) yield {kind: "tab-content"};
    if (pending) {
      const previous = pending;
      pending = undefined;
      if (unit >= 0xdc00 && unit <= 0xdfff) {
        yield { ...previous, value: previous.value + value };
        return;
      }
      yield previous;
    }
    const border = characterBorder ? (yield {kind: "group-read", index: characterBorder}) ?? 0 : 0;
    const step: Extract<RtfTextStep, {kind: "text"}> = { kind: "text", ...(editable && characterStyle !== undefined ? {characterStyle, characterBoldReset} : {}), ...(editable && hasParagraphStyles && boldReset ? {boldReset: true} : {}), border, ...(revisionId && !storyDepth && !noteDepth ? {trackedChange: {kind: revisionId % 2 ? "deletion" : "insertion", id: revisionId, author: revisionAuthor, date: revisionDate}} : {}), languageId: editable ? languageId : 0, languageAsianId: editable ? languageAsianId : 0, languageCsId: editable ? languageCsId : 0, list: storyDepth ? undefined : paragraphList, ...(ruby ? {ruby} : {}), ...dropdown ? {dropdown} : {}, lineSpacing: lineSpace ? {line: Math.abs(lineSpace), rule: lineMultiple ? "auto" : lineSpace < 0 ? "exact" : "atLeast"} : undefined, before, beforeAuto, after, afterAuto, contextualSpacing, paragraphEnd, paragraphBorders, paragraphBorderWidths: [...paragraphBorderWidths], paragraphBorderSpaces: [...paragraphBorderSpaces], paragraphBorderColors, paragraphFill, paragraphMarkHidden: paragraphEnd && !!runHidden, outlineLevel, pageBreakBefore: pageBreakBefore && !storyDepth, keepLines, keepNext, widowControl, textAlignment, leftIndent, firstLineIndent, rightIndent, pageField, ...(pageField && resultPageFormat ? {pageFieldFormat: resultPageFormat} : {}), sequenceField: resultDepth && resultField === "SEQ" ? sequenceField : undefined, pageReference: resultDepth && resultField === "PAGEREF" ? pageReference : undefined, formField: resultDepth && resultField === "FORMTEXT" ? {name: "form-text", id: field, fixed: false} : resultDepth && resultField === "FORMCHECKBOX" ? {name: "form-checkbox", id: field, fixed: false, checked: resultChecked} : undefined, uri, alignment: alignment === "left" && direction === "ltr" ? undefined : alignment, direction, color: color ? color - 1 : 0, autoColor: color === 0, highlight, shading, font, fontCs, autoKerning, characterSpacing, horizontalScale, hidden: paragraphEnd ? undefined : runHidden, smallCaps, caps, shadow, bold: bold || inheritedBold && !boldReset || inheritedCharacterBold && !characterBoldReset, boldCs, italicCs, italic, imprint, strike: strikeState & 2 && (!(strikeState & 1) || strikeState & 4) ? "double" : !!(strikeState & 1), outline, underline, script, size: ruby?.size ?? fontSize / 2, sizeCs: fontSizeCs / 2, baselineRise: 0, position: textPosition || undefined, value } as const;
    if (label) yield {...step, listLabel: true, bold: paragraphList?.levels[listLevel]?.bold ?? step.bold, italic: paragraphList?.levels[listLevel]?.italic ?? step.italic, strike: paragraphList?.levels[listLevel]?.strike ?? step.strike, font: paragraphList?.levels[listLevel]?.font ?? step.font, size: paragraphList?.levels[listLevel]?.size ?? step.size, value: label, paragraphEnd: false, pageField: undefined, pageFieldFormat: undefined, sequenceField: undefined, formField: undefined};
    if (!storyDepth && paragraphEnd) paragraphStart = true;
    // Retain one lookahead character; importers materialize legacy spaces after resolving the font.
    if (longerSpaceSequence && value === " ") {
      if (pendingSpace) {
        yield {...pendingSpace, expandedSpace: true};
        pendingSpace = {...step, expandedSpace: true};
      } else pendingSpace = step;
      return;
    }
    yield* finishSpace();
    if (unit >= 0xd800 && unit <= 0xdbff) pending = step;
    else yield step;
  }
  while (position < size) {
    const byte = yield { kind: "read", position: position++ };
    if (byte === 123 || byte === 125 || byte === 92) yield* finishSpace();
    if (pdf && noteDepth && (byte === 123 || byte === 125 || byte === 92)) {
      // A second Unicode control can complete the preceding surrogate.
      const unit = noteText.charCodeAt(noteText.length - 1);
      if (!(unit >= 0xd800 && unit <= 0xdbff)) yield* flushNote();
    }
    if (byte === 123) {
      yield {kind: "group-write", index: depth * groupSize + 48, value: characterStyle === undefined ? 0 : (characterStyle + 1) * 2 + Number(characterBoldReset)};
      yield {kind: "group-write", index: depth * groupSize + groupSize - 2, value: characterBorder};
      yield {kind: "tab-group", active: true};
      skip = 0;
      yield {kind: "group-write", index: depth * groupSize + 28, value: (languageAsianId * 65536 + languageId) * 4 + languageRun};
      yield {kind: "group-write", index: depth * groupSize + 29, value: languageCsId};
      yield {kind: "group-write", index: depth * groupSize + 26, value: fontCs + 1};
      yield {kind: "group-write", index: depth * groupSize + 27, value: fontSizeCs};
      for (let edge = 0; edge < 4; edge++) yield {kind: "group-write", index: depth * groupSize + 36 + edge, value: paragraphBorderWidths[edge]!};
      for (let edge = 0; edge < 4; edge++) yield {kind: "group-write", index: depth * groupSize + 40 + edge, value: paragraphBorderSpaces[edge]!};
      for (let edge = 0; edge < 4; edge++) yield {kind: "group-write", index: depth * groupSize + 44 + edge, value: paragraphBorderColors[edge]!};
      yield {kind: "group-write", index: depth * groupSize + 35, value: paragraphBorders | (borderEdge << 16)};
      yield {kind: "group-write", index: depth * groupSize + 31, value: paragraphFill};
      yield { kind: "group-write", index: depth * groupSize, value: hidden ? 1 : 0 };
      yield { kind: "group-write", index: depth * groupSize + 1, value: (inheritedCharacterBold ? 134217728 : 0) | (inheritedBold ? 67108864 : 0) | (boldReset ? 33554432 : 0) | (runHidden === undefined ? 0 : runHidden ? 1024 : 512) | (italicCs ? 16777216 : 0) | (boldCs ? 8388608 : 0) | (complexRun ? 4194304 : 0) | (outline === undefined ? 0 : outline ? 256 : 128) | (bold ? 1 : 0) | (autoKerning ? 2 : 0) | (imprint === true ? 4096 : imprint === false ? 8192 : 0) | (smallCaps === undefined ? 0 : smallCaps ? 64 : 32) | (caps === undefined ? 0 : caps ? 24 : 8) | (shadow === true ? 1048576 : shadow === false ? 2097152 : 0) };
      yield { kind: "group-write", index: depth * groupSize + 2, value: fontSize };
      yield { kind: "group-write", index: depth * groupSize + 3, value: font + 1 };
      yield { kind: "group-write", index: depth * groupSize + 4, value: italic ? 1 : 0 };
      yield { kind: "group-write", index: depth * groupSize + 5, value: color };
      yield { kind: "group-write", index: depth * groupSize + 6, value: underline };
      yield { kind: "group-write", index: depth * groupSize + 7, value: unicodeFallback };
      yield { kind: "group-write", index: depth * groupSize + 8, value: strikeState };
      yield { kind: "group-write", index: depth * groupSize + 9, value: script };
      yield { kind: "group-write", index: depth * groupSize + 10, value: alignment === "distribute" ? 5 : alignment === "left" ? 4 : alignment === "both" ? 3 : alignment === "right" ? 2 : alignment === "center" ? 1 : 0 };
      yield { kind: "group-write", index: depth * groupSize + 11, value: fieldDepth };
      yield { kind: "group-write", index: depth * groupSize + 12, value: 0 };
      yield {kind: "group-write", index: depth * groupSize + 13, value: field};
      yield {kind: "group-write", index: depth * groupSize + 14, value: uri};
      yield {kind: "group-write", index: depth * groupSize + 15, value: before};
      yield {kind: "group-write", index: depth * groupSize + 16, value: after};
      // IntegerTable stores unsigned values; keep signed twips in the group state.
      yield {kind: "group-write", index: depth * groupSize + 17, value: Math.abs(leftIndent) * 2 + (leftIndent < 0 ? 1 : 0)};
      yield {kind: "group-write", index: depth * groupSize + 18, value: Math.abs(firstLineIndent) * 2 + (firstLineIndent < 0 ? 1 : 0)};
      yield {kind: "group-write", index: depth * groupSize + 20, value: Math.abs(lineSpace) * 2 + (lineSpace < 0 ? 1 : 0)};
      yield {kind: "group-write", index: depth * groupSize + 21, value: (lineMultiple ? 1 : 0) | (keepLines ? 2 : 0) | (keepNext ? 4 : 0) | (widowControl ? 8 : 0) | (outlineLevel << 5) | (pageBreakBefore ? 512 : 0) | (beforeAuto === undefined ? 0 : beforeAuto ? 1024 : 2048) | (afterAuto === undefined ? 0 : afterAuto ? 4096 : 8192) | (contextualSpacing ? 16384 : 0) | ((textAlignment === undefined ? 0 : docxTextAlignments.indexOf(textAlignment) + 1) << 15) | (direction === "rtl" ? 16 : 0)};
      yield {kind: "group-write", index: depth * groupSize + 19, value: highlight};
      yield {kind: "group-write", index: depth * groupSize + 30, value: shading};
      yield {kind: "group-write", index: depth * groupSize + 22, value: Math.abs(rightIndent) * 2 + (rightIndent < 0 ? 1 : 0)};
      yield {kind: "group-write", index: depth * groupSize + 23, value: characterSpacing === undefined ? 0 : Math.abs(characterSpacing) * 2 + (characterSpacing < 0 ? 2 : 1)};
      yield {kind: "group-write", index: depth * groupSize + 24, value: horizontalScale ?? 0};
      yield {kind: "group-write", index: depth * groupSize + 25, value: Math.abs(textPosition) * 2 + (textPosition < 0 ? 1 : 0)};
      yield {kind: "list-write", index: depth * 4096 + 3, value: listSelection * 16 + listLevel};
      yield {kind: "list-write", index: depth * 4096 + 7, value: legacySelected};
      yield {kind: "group-write", index: depth * groupSize + 32, value: revisionId};
      yield {kind: "group-write", index: depth * groupSize + 33, value: revisionAuthor};
      yield {kind: "group-write", index: depth * groupSize + 34, value: revisionDate};
      depth++;
    } else if (byte === 125) {
      if (revisionTableDepth === depth) {revisionTableDepth = 0; revisionAuthorText = "";}
      if (bookmarkDepth && bookmarkDepth === depth) {
        if (bookmarkText) yield {kind: "bookmark-text", value: bookmarkText};
        yield {kind: "bookmark-end", start: bookmarkStart};
        bookmarkDepth = 0; bookmarkText = "";
      }
      if (legacyAffixDepth === depth) legacyAffixDepth = 0;
      if (levelTextDepth && depth === levelTextDepth) {
        const label = levelText.slice(1, -1);
        listText = legacyDepth ? levelText : levelText.endsWith(";") && levelText.charCodeAt(0) === label.length ? label : "";
        levelTextDepth = 0;
      }
      if (listLevelDepth && depth === listLevelDepth) {
        listLevels.push({start: listStart, format: listFormat, follow: listFollow, alignment: listAlignment, isLegal: listLegal, leftIndent: listLeft, firstLineIndent: listFirstLine, font: listFont, size: listSize, bold: listBold, italic: listItalic, strike: listStrike, text: listText || (listFormat === 23 ? "" : `${String.fromCharCode(listLevels.length)}.`)});
        listLevelDepth = 0;
      }
      if (listDepth && depth === listDepth) {
        const supported = listLevels.every(level => level.format === 0 || level.format === 1 || level.format === 4 || level.format === 23 && [...level.text].length === 1 && level.text.codePointAt(0)! > 31);
        yield {kind: "list-write", index: listId * 4096, value: supported ? listLevels.length : 0};
        if (supported) for (const [index, level] of listLevels.entries()) {
          const row = listId * 4096 + 8 + index * 266;
          yield {kind: "list-write", index: row, value: level.start};
          yield {kind: "list-write", index: row + 1, value: level.format};
          yield {kind: "list-write", index: row + 3, value: level.text.length};
          // Label text occupies slots 4..258; following slots retain label formatting and list indentation.
          yield {kind: "list-write", index: row + 259, value: level.font === undefined ? 0 : level.font + 1};
          yield {kind: "list-write", index: row + 260, value: (level.size ?? 0) * 2};
          yield {kind: "list-write", index: row + 261, value: level.isLegal ? 1 : 0};
          yield {kind: "list-write", index: row + 262, value: (level.bold === undefined ? 0 : level.bold ? 2 : 1) | (level.italic === undefined ? 0 : level.italic ? 8 : 4) | (level.strike === undefined ? 0 : level.strike ? 32 : 16)};
          yield {kind: "list-write", index: row + 263, value: level.follow | (level.alignment << 2)};
          yield {kind: "list-write", index: row + 264, value: level.firstLineIndent === undefined ? 0 : Math.abs(level.firstLineIndent) * 2 + (level.firstLineIndent < 0 ? 2 : 1)};
          yield {kind: "list-write", index: row + 265, value: level.leftIndent === undefined ? 0 : Math.abs(level.leftIndent) * 2 + (level.leftIndent < 0 ? 2 : 1)};
          for (let char = 0; char < level.text.length; char++) yield {kind: "list-write", index: row + 4 + char, value: level.text.charCodeAt(char)};
        }
        listDepth = 0;
      }
      if (depth === overrideDepth) {
        yield {kind: "list-write", index: overrideId * 4096 + 1, value: listId};
        yield {kind: "list-write", index: overrideId * 4096 + 6, value: overrideStart};
        overrideDepth = 0;
      }
      if (depth === listTableDepth) listTableDepth = 0;
      if (depth === overrideTableDepth) overrideTableDepth = 0;
      const selection = (yield {kind: "list-read", index: Math.max(0, depth - 1) * 4096 + 3}) ?? 0;
      listSelection = Math.floor(selection / 16); listLevel = selection % 16;
      legacySelected = (yield {kind: "list-read", index: Math.max(0, depth - 1) * 4096 + 7}) ?? 0;
      if (legacyDepth && depth === legacyDepth) {
        legacyDepth = 0;
        legacySelected = legacyBody && legacyDecimal ? 1 : 0;
        if (legacyBullet && [...listText].length === 1 && listText.codePointAt(0)! > 31) {
          // Odd IDs hold legacy definitions; even IDs hold modern list IDs.
          // Repeated bullets share a definition without rewriting earlier labels.
          if (listText !== bulletText || listFont !== bulletFont) {
            bulletId += 2; bulletText = listText; bulletFont = listFont;
          }
          legacySelected = bulletId;
        }
        if (legacySelected) {
          listSelection = listLevel = 0;
          const row = legacySelected * 4096, label = legacyBullet ? listText : `${legacyBefore}\u0000${legacyAfter ?? "."}`;
          if (label.length > 255) throw new RangeError("RTF list label exceeds 255 characters");
          // Definition 1 keeps the decimal counter across paragraph-local PN groups.
          if (!(yield {kind: "list-read", index: row})) {
            yield {kind: "list-write", index: row, value: 1};
            yield {kind: "list-write", index: row + 8, value: legacyBullet ? 1 : legacyStart};
            yield {kind: "list-write", index: row + 9, value: legacyBullet ? 23 : 0};
            yield {kind: "list-write", index: row + 11, value: label.length};
            yield {kind: "list-write", index: row + 8 + 259, value: legacyBullet ? (listFont ?? font) + 1 : legacyFont === undefined ? 0 : legacyFont + 1};
            for (let char = 0; char < label.length; char++)
              yield {kind: "list-write", index: row + 12 + char, value: label.charCodeAt(char)};
          }
        }
      }
      if (commentDepth === depth) {
        if (commentDestination === "atndate") {
          const value = Number(commentText.trim());
          if (commentText.trim() && Number.isInteger(value) && value >= -2147483648 && value <= 4294967295) {
            const packed = value >>> 0, minute = packed & 63, hour = packed >>> 6 & 31, day = packed >>> 11 & 31, month = packed >>> 16 & 15, year = (packed >>> 20 & 511) + 1900;
            if (minute < 60 && hour < 24 && day && day <= 31 && month && month <= 12)
              yield {kind: "comment-date", value: new Date(Date.UTC(year, month - 1, day, hour, minute)).toISOString().slice(0, 19) + "Z"};
          }
          commentText = "";
        } else {yield* flushComment(); yield {kind: "comment-destination", destination: commentDestination, active: false};}
        commentDepth = 0;
      }
      if (annotationDepth === depth) {yield* flushComment(); yield {kind: "comment-destination", destination: "annotation", active: false}; annotationDepth = 0;}
      let completedRuby: ReturnType<typeof rtfRubyInstruction>;
      let completedNoteLabel: string | undefined;
      if (noteDepth && depth === noteDepth) {
        if (txt) {
          if (textNoteAutomatic) { yield* startNote(); completedNoteLabel = noteLabel; }
          textNoteAutomatic = false;
        } else {
          yield* startNote(); yield* flushNote();
          while (noteParagraphs > 1) { yield {kind: "footnote-paragraph"}; noteParagraphs--; }
          yield {kind: "footnote-end"};
        }
        noteDepth = 0; noteStarted = false; endnote = false; noteParagraphs = 0;
      }
      if (stylesheetDepth && depth === stylesheetDepth + 1 && styleDefinition) {
        if (styleDefinition.family === "paragraph") paragraphStyleCount++; else characterStyleCount++;
        yield {...styleDefinition, ...(styleDefinition.name === undefined ? {} : {name: styleDefinition.name.trim()})}; styleDefinition = undefined;
      }
      if (depth === stylesheetDepth) stylesheetDepth = 0;
      if (depth === entryDepth) { yield* flushEntry(); yield {kind: "dropdown-entry-end"}; entryCount++; entryDepth = 0; }
      if (generatorDepth === depth) {
        if (generatorPrefix.toLowerCase() !== "microsoft") longerSpaceSequence = false;
        generatorDepth = 0;
      }
      if (picture?.depth === depth) {
        if (picture.format) {
          if (!storyDepth && defaultTabStop !== undefined) {
            yield {kind: "default-tab-stop", value: defaultTabStop};
            defaultTabStop = undefined;
          }
          if (pending) { yield pending; pending = undefined; }
          yield* startSection();
          if (!storyDepth && !noteDepth) bodyStarted = true;
          yield {kind: "picture", format: picture.format, position: picture.position, length: picture.end - picture.position, binary: picture.binary, width: picture.width, height: picture.height, scaleX: picture.scaleX, scaleY: picture.scaleY, crop: picture.crop};
        }
        picture = undefined;
      }
      skip = 0;
      if (resultDepth && depth === resultDepth) {
        if (!resultEmitted && resultField !== "FORMTEXT" && (resultField !== "SEQ" || pdf)) yield* text("1");
        resultDepth = 0;
        resultPageFormat = undefined;
      }
      if (formFieldDepth && depth === formFieldDepth) {
        if (formFieldType === 1 && fieldDepth) yield {kind: "group-write", index: (fieldDepth - 1) * groupSize + 12, value: formFieldResult === 1 ? 5 : 4};
        formFieldDepth = 0;
      }
      if (instructionDepth && depth === instructionDepth) {
        const words = docxFieldWords(instruction);
        // Preserve the first numeric switch, including its case, through pagination.
        // RTF totals accept PAGE switches; leave DOCX total-field validation unchanged.
        const page = pdf && instruction.length < 128 ? docxPageInstruction(words[0]?.toUpperCase() === "NUMPAGES" ? ["PAGE", ...words.slice(1)].join(" ") : instruction) ??
          (["PAGE", "NUMPAGES"].includes(words[0]?.toUpperCase() ?? "") && (words.length === 3 && words[1] === "\\*" && words[2]?.toUpperCase() === "CHARFORMAT" ||
            words.length === 5 && words[1] === "\\*" && words[3] === "\\*" && words[2]?.toUpperCase() === "MERGEFORMAT" && words[4]?.toUpperCase() === "MERGEFORMAT") ? {field: "PAGE" as const} : undefined) : undefined;
        const field = instruction.length < 128 && (words.length === 1 || words.length === 3 && words[1] === "\\*" && words[2]?.toUpperCase() === "MERGEFORMAT") && words[0]?.toUpperCase();
        if (fieldDepth) {
          const form = (pdf || !storyDepth) && (pdf && instruction.trim().toUpperCase() === "FORMCHECKBOX" || editable === "docx" || editable === "odt" && ["FORMTEXT", "FORMCHECKBOX"].includes(instruction.trim().toUpperCase())) && instruction.length < 128 ? instruction.trim().toUpperCase() : "";
          const checked = form === "FORMCHECKBOX" && (yield {kind: "group-read", index: (fieldDepth - 1) * groupSize + 12}) === 5;
          // Low three bits keep the field kind; the remaining bits keep its format.
          yield {kind: "group-write", index: (fieldDepth - 1) * groupSize + 12, value: page ? (words[0]?.toUpperCase() === "NUMPAGES" ? 1 : 2) + 8 * (docxPageNumberFormats.indexOf(page.numberFormat ?? "") + 1) : field === "PAGE" ? 2 : field === "NUMPAGES" ? 1 : form === "FORMTEXT" ? 3 : form === "FORMCHECKBOX" ? checked ? 5 : 4 : 0};
        }
        instructionDepth = 0; instruction = "";
      }
      if (depth === storyDepth) {
        if (pending) { yield pending; pending = undefined; }
        yield { kind: storyKind, active: false }; storyDepth = 0;
      }
      if (uriInstructionDepth && depth === uriInstructionDepth) {
        if (((pdf || editable === "docx" || editable === "odt") && fieldDepth || txt && field) && !storyDepth && !inRow) completedRuby = rtfRubyInstruction(rubyInstruction);
        yield* finishUri(); uriInstructionDepth = 0; uriText = ""; rubyInstruction = "";
      }
      if (depth === colorTableDepth) colorTableDepth = 0;
      if (depth === fontTableDepth) fontTableDepth = 0;
      if (depth) {
        yield {kind: "tab-group", active: false};
        depth--;
        paragraphBorderColors = [];
        for (let edge = 0; edge < 4; edge++) paragraphBorderColors.push((yield {kind: "group-read", index: depth * groupSize + 44 + edge}) ?? 0);
        characterBorder = (yield {kind: "group-read", index: depth * groupSize + groupSize - 2}) ?? 0;
        const borderState = (yield {kind: "group-read", index: depth * groupSize + 35}) ?? 0;
        paragraphBorders = borderState & 65535; borderEdge = borderState >> 16;
        for (let edge = 0; edge < 4; edge++) paragraphBorderWidths[edge] = (yield {kind: "group-read", index: depth * groupSize + 36 + edge}) ?? 8;
        for (let edge = 0; edge < 4; edge++) paragraphBorderSpaces[edge] = (yield {kind: "group-read", index: depth * groupSize + 40 + edge}) ?? 0;
        paragraphFill = (yield {kind: "group-read", index: depth * groupSize + 31}) ?? 0;
        revisionId = (yield {kind: "group-read", index: depth * groupSize + 32}) ?? 0;
        revisionAuthor = (yield {kind: "group-read", index: depth * groupSize + 33}) ?? 0;
        revisionDate = (yield {kind: "group-read", index: depth * groupSize + 34}) ?? 0;
        const languageState = (yield {kind: "group-read", index: depth * groupSize + 28}) ?? 0;
        languageAsianId = Math.floor(languageState / 262144);
        languageId = Math.floor(languageState / 4) % 65536; languageRun = languageState % 4;
        languageCsId = (yield {kind: "group-read", index: depth * groupSize + 29}) ?? 0;
        highlight = (yield {kind: "group-read", index: depth * groupSize + 19}) ?? 0;
        shading = (yield {kind: "group-read", index: depth * groupSize + 30}) ?? 0;
        const retainedLine = (yield {kind: "group-read", index: depth * groupSize + 20}) ?? 0;
        lineSpace = Math.floor(retainedLine / 2) * (retainedLine % 2 ? -1 : 1);
        const paragraphFlags = (yield {kind: "group-read", index: depth * groupSize + 21}) ?? 0;
        textAlignment = docxTextAlignments[(paragraphFlags >> 15) - 1];
        direction = paragraphFlags & 16 ? "rtl" : "ltr";
        lineMultiple = !!(paragraphFlags & 1); keepLines = !!(paragraphFlags & 2); keepNext = !!(paragraphFlags & 4); widowControl = !!(paragraphFlags & 8); outlineLevel = (paragraphFlags >>> 5) & 15; pageBreakBefore = !!(paragraphFlags & 512); beforeAuto = paragraphFlags & 1024 ? true : paragraphFlags & 2048 ? false : undefined; afterAuto = paragraphFlags & 4096 ? true : paragraphFlags & 8192 ? false : undefined; contextualSpacing = !!(paragraphFlags & 16384);
        before = (yield {kind: "group-read", index: depth * groupSize + 15}) ?? 0;
        after = (yield {kind: "group-read", index: depth * groupSize + 16}) ?? 0;
        fieldDepth = (yield {kind: "group-read", index: depth * groupSize + 11}) ?? 0;
        hidden = Boolean(yield { kind: "group-read", index: depth * groupSize });
        const characterFlags = (yield { kind: "group-read", index: depth * groupSize + 1 }) ?? 0;
        boldReset = !!(characterFlags & 33554432);
        const selectedCharacter = (yield {kind: "group-read", index: depth * groupSize + 48}) ?? 0;
        characterStyle = selectedCharacter ? Math.floor(selectedCharacter / 2) - 1 : undefined;
        characterBoldReset = !!(selectedCharacter % 2);
        inheritedBold = !!(characterFlags & 67108864);
        inheritedCharacterBold = !!(characterFlags & 134217728);
        runHidden = characterFlags & 1024 ? true : characterFlags & 512 ? false : undefined;
        outline = characterFlags & 256 ? true : characterFlags & 128 ? false : undefined;
        italicCs = !!(characterFlags & 16777216); boldCs = !!(characterFlags & 8388608); bold = !!(characterFlags & 1); autoKerning = !!(characterFlags & 2);
        const retainedSpacing = (yield {kind: "group-read", index: depth * groupSize + 23}) ?? 0;
        horizontalScale = (yield {kind: "group-read", index: depth * groupSize + 24}) || undefined;
        characterSpacing = retainedSpacing ? Math.floor((retainedSpacing - 1) / 2) * (retainedSpacing % 2 ? 1 : -1) : undefined;
        imprint = characterFlags & 4096 ? true : characterFlags & 8192 ? false : undefined;
        caps = characterFlags & 8 ? !!(characterFlags & 16) : undefined;
        smallCaps = characterFlags & 64 ? true : characterFlags & 32 ? false : undefined;
        shadow = characterFlags & 1048576 ? true : characterFlags & 2097152 ? false : undefined;
        fontCs = ((yield {kind: "group-read", index: depth * groupSize + 26}) ?? 0) - 1;
        fontSizeCs = (yield {kind: "group-read", index: depth * groupSize + 27}) ?? 24;
        complexRun = !!(characterFlags & 4194304);
        fontSize = (yield { kind: "group-read", index: depth * groupSize + 2 }) ?? 24;
        font = ((yield { kind: "group-read", index: depth * groupSize + 3 }) ?? defaultFont + 1) - 1;
        italic = Boolean(yield { kind: "group-read", index: depth * groupSize + 4 });
        color = (yield { kind: "group-read", index: depth * groupSize + 5 }) ?? 0;
        unicodeFallback = (yield { kind: "group-read", index: depth * groupSize + 7 }) ?? 1;
        underline = (yield { kind: "group-read", index: depth * groupSize + 6 }) ?? 0;
        strikeState = (yield { kind: "group-read", index: depth * groupSize + 8 }) ?? 0;
        script = (yield { kind: "group-read", index: depth * groupSize + 9 }) ?? 0;
        const retainedPosition = (yield {kind: "group-read", index: depth * groupSize + 25}) ?? 0;
        textPosition = Math.floor(retainedPosition / 2) * (retainedPosition % 2 ? -1 : 1);
        const retainedAlignment = yield { kind: "group-read", index: depth * groupSize + 10 };
        alignment = retainedAlignment === 5 ? "distribute" : retainedAlignment === 4 ? "left" : retainedAlignment === 3 ? "both" : retainedAlignment === 2 ? "right" : retainedAlignment === 1 ? "center" : undefined;
        field = (yield {kind: "group-read", index: depth * groupSize + 13}) ?? 0;
        uri = (yield {kind: "group-read", index: depth * groupSize + 14}) ?? 0;
        const left = (yield {kind: "group-read", index: depth * groupSize + 17}) ?? 0;
        const first = (yield {kind: "group-read", index: depth * groupSize + 18}) ?? 0;
        const right = (yield {kind: "group-read", index: depth * groupSize + 22}) ?? 0;
        rightIndent = Math.floor(right / 2) * (right % 2 ? -1 : 1);
        leftIndent = Math.floor(left / 2) * (left % 2 ? -1 : 1);
        firstLineIndent = Math.floor(first / 2) * (first % 2 ? -1 : 1);
      } else { characterStyle = undefined; characterBoldReset = inheritedCharacterBold = false; inheritedBold = false; boldReset = false; paragraphBorderWidths.fill(8); paragraphBorderSpaces.fill(0); paragraphBorderColors = [0, 0, 0, 0]; paragraphBorders = borderEdge = 0; paragraphFill = 0; runHidden = undefined; languageCsId = 0; caps = undefined; smallCaps = undefined; shadow = undefined; autoKerning = true; characterSpacing = undefined; horizontalScale = undefined; outlineLevel = 0; pageBreakBefore = keepLines = keepNext = widowControl = false; lineSpace = 0; lineMultiple = false; beforeAuto = afterAuto = undefined; contextualSpacing = false; before = after = 0; leftIndent = firstLineIndent = rightIndent = 0; outline = undefined; field = uri = 0; direction = "ltr"; alignment = undefined; textAlignment = undefined; hidden = false; boldCs = italicCs = false; bold = false; italic = false; strikeState = 0; imprint = undefined; underline = 0; script = 0; textPosition = 0; fontSize = fontSizeCs = 24; font = defaultFont; color = highlight = shading = 0; unicodeFallback = 1; }
      if (completedNoteLabel !== undefined) yield* text(completedNoteLabel);
      if (completedRuby && txt && !hidden) {
        for (const character of completedRuby.base) yield* text(character);
      } else if (completedRuby && !txt) {
        const {annotation, base, alignment, size} = completedRuby;
        for (const [isAnnotation, value] of [[true, annotation], [false, base]] as const) {
          const ruby: DocxRuby = {id: field, annotation: isAnnotation, alignment, size: isAnnotation ? size : fontSize / 2, baseSize: fontSize / 2};
          for (const character of value) yield* text(character, undefined, false, undefined, ruby);
        }
      }
    } else if (byte === 92) {
      const symbol = yield { kind: "read", position: position++ };
      if (symbol === 42) { if (skip) skip--; else hidden = true; }
      else if (symbol === 92 || symbol === 123 || symbol === 125) { if (skip) skip--; else if (!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable) yield* text(latin1[symbol]!); }
      else if (symbol === 39) {
        const first = hex(yield { kind: "read", position: position++ });
        const second = hex(yield { kind: "read", position: position++ });
        if (skip) skip--; else if ((!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable) && first >= 0 && second >= 0) yield* text(latin1[first * 16 + second]!);
      } else if (letter(symbol)) {
        let word = String.fromCharCode(symbol!), next = yield { kind: "read", position };
        while (letter(next)) {
          // Bound control words, including listoverridetable.
          if (word.length < 32) word += String.fromCharCode(next!);
          position++; next = yield { kind: "read", position };
        }
        let negative = false, parameter = 0, hasParameter = false;
        if (next === 45) { negative = true; position++; next = yield { kind: "read", position }; }
        while (digit(next)) {
          hasParameter = true; parameter = parameter * 10 + next! - 48;
          position++; next = yield { kind: "read", position };
        }
        if (negative) parameter = -parameter;
        if (next === 32) position++;
        if (skip) {
          skip--;
          if (word === "bin" && Number.isSafeInteger(parameter) && parameter > 0) position += parameter;
          continue;
        }
        if ((editable || pdf || txt) && !storyDepth && !noteDepth && !annotationDepth && !commentDepth && !bookmarkDepth && depth &&
            (word === "bkmkstart" || word === "bkmkend") && !(yield {kind: "group-read", index: (depth - 1) * groupSize})) {
          if (pending) {yield pending; pending = undefined;}
          bookmarkDepth = depth; bookmarkStart = word === "bkmkstart"; hidden = false;
          continue;
        }
        if (word === "revtbl" && depth && !(yield {kind: "group-read", index: (depth - 1) * groupSize})) {
          revisionTableDepth = depth; revisionAuthorIndex = 0; revisionAuthorText = ""; hidden = false;
          continue;
        }
        if (!hidden && !revisionTableDepth && !storyDepth && !noteDepth) {
          // Writer treats REVISIONS as a document flag, including REVISIONS0.
          if (word === "revisions") yield {kind: "track-revisions"};
          if (word === "revised" || word === "deleted") revisionId = ++revisionCount * 2 + Number(word === "deleted");
          else if ((word === "revauth" || word === "revauthdel") && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) {
            revisionAuthor = parameter; if (revisionId) revisionId = ++revisionCount * 2 + revisionId % 2;
          } else if ((word === "revdttm" || word === "revdttmdel") && hasParameter && Number.isInteger(parameter) && parameter >= -2147483648 && parameter <= 4294967295) {
            revisionDate = parameter >>> 0; if (revisionId) revisionId = ++revisionCount * 2 + revisionId % 2;
          }
        }
        if ((pdf || editable) && !storyDepth && !noteDepth && depth &&
            ["annotation", "atnauthor", "atnid", "atndate", "atnref", "atrfstart", "atrfend"].includes(word) &&
            !(yield {kind: "group-read", index: (depth - 1) * groupSize})) {
          if (pending) {yield pending; pending = undefined;}
          yield* flushComment();
          const destination = word as RtfCommentDestination;
          if (destination === "annotation") {
            if (annotationDepth) throw new Error("Unsupported nested RTF annotation");
            annotationDepth = depth;
          } else {commentDepth = depth; commentDestination = destination;}
          hidden = false;
          if (destination === "atndate") {commentText = hasParameter ? String(parameter) : "";}
          else yield {kind: "comment-destination", destination, active: true};
          continue;
        }
        if ((pdf || txt || html || editable === "docx" || editable === "odt") && word === "footnote" && !storyDepth && depth && !(yield {kind: "group-read", index: (depth - 1) * groupSize})) {
          if (noteDepth) throw new Error("Unsupported nested RTF footnote");
          if (pending) { yield pending; pending = undefined; }
          noteAnchor = pdf ? currentNoteStyle() : undefined;
          noteDepth = depth; hidden = false;
        }
        if (noteDepth && word === "ftnalt") {
          if (noteStarted) throw new Error("Invalid RTF endnote destination");
          endnote = true; hidden = false;
        }
        if (txt && noteDepth && !hidden && word === "chftn") textNoteAutomatic = true;
        if (pdf && noteDepth && !hidden && word === "chftn") {
          yield* startNote();
          yield {kind: "footnote-text", value: noteLabel, style: currentNoteStyle(), marker: true};
          continue;
        }
        if (word === "pn" && !legacyDepth && !storyDepth && !noteDepth && depth &&
            !(yield {kind: "group-read", index: (depth - 1) * groupSize})) {
          legacyDepth = depth; legacyBody = legacyDecimal = legacyBullet = false; legacyStart = 1; hidden = true;
          listText = ""; listFont = font;
          legacyBefore = ""; legacyAfter = undefined;
          legacyFont = undefined;
        }
        if (legacyDepth) {
          if (depth === legacyDepth && word === "pnlvlbody") legacyBody = true;
          if (depth === legacyDepth && word === "pndec") legacyDecimal = true;
          if (depth === legacyDepth && word === "pnlvlblt") legacyBullet = true;
          if (depth === legacyDepth && word === "pnf" && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) listFont = legacyFont = parameter;
          if (legacyBullet && word === "pntxtb" && depth === legacyDepth + 1) {levelTextDepth = depth; levelText = "";}
          if (depth === legacyDepth && word === "pnstart") {
            if (!hasParameter || !Number.isInteger(parameter) || parameter < 0 || parameter > 2147483647)
              throw new RangeError("Invalid RTF list value");
            legacyStart = parameter;
          }
          if (!legacyBullet && depth === legacyDepth + 1 && (word === "pntxtb" || word === "pntxta")) {
            legacyAffixDepth = depth; legacySuffix = word === "pntxta";
            if (legacySuffix) legacyAfter ??= "";
          }
          if (word === "bin" && Number.isSafeInteger(parameter) && parameter > 0) {position += parameter; continue;}
          if (!levelTextDepth && !legacyAffixDepth && word !== "uc") continue;
        }
        if (word === "listtable") {listTableDepth = depth; hidden = true;}
        if (word === "listoverridetable") {overrideTableDepth = depth; hidden = true;}
        if (word === "listtext" || word === "pntext") hidden = true;
        if (listTableDepth || overrideTableDepth) {
          if (word === "list" && listTableDepth) {listDepth = depth; listId = 0; listStart = 1; listFormat = 0; listLevels = []; listText = "";}
          if (word === "listoverride" && overrideTableDepth) {overrideDepth = depth; listId = overrideId = overrideStart = 0;}
          if (word === "listlevel" && listDepth) {
            if (listLevels.length >= 9 || listLevelDepth) throw new RangeError("RTF lists support at most nine levels");
            listLevelDepth = depth; listStart = 1; listFormat = 0; listText = ""; listFont = listSize = undefined; listLegal = false; listBold = listItalic = listStrike = undefined; listFirstLine = listLeft = undefined; listFollow = listAlignment = 0;
          }
          if (word === "li" && listLevelDepth === depth) {
            if (!hasParameter || !Number.isSafeInteger(Math.abs(parameter) * 2 + 2)) throw new Error("Invalid RTF list left indent");
            listLeft = parameter;
          }
          if (word === "fi" && listLevelDepth === depth) {
            if (!hasParameter || !Number.isSafeInteger(Math.abs(parameter) * 2 + 2)) throw new Error("Invalid RTF list first-line indent");
            listFirstLine = parameter;
          }
          if (word === "leveljc" && listLevelDepth === depth && hasParameter && parameter >= 0 && parameter <= 2) listAlignment = parameter;
          if (word === "levelfollow" && listLevelDepth === depth && hasParameter && parameter >= 0 && parameter <= 2) listFollow = parameter;
          if (word === "levellegal" && listLevelDepth === depth) listLegal = !hasParameter || parameter !== 0;
          if (word === "f" && listLevelDepth === depth && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) listFont = parameter;
          if (word === "b" && listLevelDepth === depth) listBold = !hasParameter || parameter !== 0;
          if (word === "i" && listLevelDepth === depth) listItalic = !hasParameter || parameter !== 0;
          if (word === "strike" && listLevelDepth === depth) listStrike = !hasParameter || parameter !== 0;
          if (word === "fs" && listLevelDepth === depth && hasParameter && Number.isSafeInteger(parameter) && parameter > 0) listSize = parameter / 2;
          if (word === "leveltext" && listDepth) {levelTextDepth = depth; levelText = "";}
          if (["listid", "levelstartat", "levelnfc", "ls"].includes(word)) {
            if (!hasParameter || !Number.isInteger(parameter) || Math.abs(parameter) > 2147483647 || word !== "listid" && parameter < 0)
              throw new RangeError("Invalid RTF list value");
            if (word === "listid") listId = Math.abs(parameter) * 4 + (parameter < 0 ? 2 : 4);
            else if (word === "levelstartat") {
              if (overrideDepth) overrideStart = parameter + 1;
              else listStart = parameter;
            }
            else if (word === "levelnfc") listFormat = parameter;
            else overrideId = parameter;
          }
        } else if (!hidden && (word === "ls" || word === "ilvl")) {
          if (!hasParameter || !Number.isInteger(parameter) || parameter < 0 || parameter > (word === "ilvl" ? 8 : 2147483647))
            throw new RangeError("Invalid RTF list selection");
          if (word === "ls") {listSelection = parameter; legacySelected = 0;} else listLevel = parameter;
        }
        if (word === "generator") { generatorDepth = depth; generatorPrefix = ""; hidden = true; }
        if (!hidden && (word === "dntblnsbdb" || word === "stshfdbch" && hasParameter && parameter !== 31505)) longerSpaceSequence = false;
        if (word === "field" && !hidden) {sequenceField = undefined; field = ++fieldCount; pageReference = undefined;}
        if (word === "fldinst" && field && !uriInstructionDepth) {
          formFieldType = -1; formFieldResult = 0; entryCount = 0;
          uriInstructionDepth = depth; instructionState = "keyword"; keywordLength = 0; escaped = false; localTarget = false; hasTarget = false; uriText = ""; citationInstruction = ""; rubyInstruction = ""; hidden = true;
        }
        if (word === "formfield" && fieldDepth && uriInstructionDepth && !formFieldDepth) {
          formFieldDepth = depth; formFieldType = -1; formFieldResult = 0;
        }
        if (formFieldDepth && hasParameter) {
          if (word === "fftype") formFieldType = parameter;
          if (word === "ffres") formFieldResult = parameter;
        }
        if ((pdf || editable !== undefined) && formFieldDepth && word === "ffl" && !entryDepth) { entryDepth = depth; entryText = ""; }
        if (word === "fldrslt" && !hidden) {
          uri = field;
          if (sequenceField?.id === field) {
            resultDepth = depth; resultEmitted = false; resultField = "SEQ";
            if (!pdf) yield* text("");
          }
          if (pageReference?.id === field) {resultDepth = depth; resultEmitted = false; resultField = "PAGEREF";}
          if (pdf && field === referenceField) {resultDepth = depth; resultField = "REF"; resultEmitted = false;}
          else if (editable && field === referenceField) yield* text("");
          if ((pdf || editable !== undefined) && field === dropdownField) { yield* text("\ufffc", undefined, false, field); hidden = true; }
        }
        // Keep the instruction on its field group; emit one styled marker, never cached digits.
        if ((pdf || editable !== undefined && !inRow) && word === "field" && !hidden) fieldDepth = depth;
        if (word === "fldinst" && fieldDepth) { instructionDepth = depth; instruction = ""; hidden = true; }
        if (word === "fldrslt" && !hidden && fieldDepth) {
          const identity = (yield {kind: "group-read", index: (fieldDepth - 1) * groupSize + 12}) ?? 0;
          const field = identity & 7;
          resultPageFormat = field === 1 || field === 2 ? docxPageNumberFormats[(identity >>> 3) - 1] : undefined;
          if (field === 1 || field === 2) { resultDepth = depth; resultEmitted = false; resultField = field === 2 ? "PAGE" : "NUMPAGES"; }
          else if (field === 3) { resultDepth = depth; resultField = "FORMTEXT"; yield* text(""); }
          else if (field === 4 || field === 5) { resultDepth = depth; resultField = "FORMCHECKBOX"; resultChecked = field === 5; resultEmitted = false; yield* text(""); }
        }
        if (word === "pict" && !hidden) picture = {depth, format: undefined, position: -1, end: -1, binary: false, width: 0, height: 0, scaleX: 100, scaleY: 100, crop: [0, 0, 0, 0]};
        if (picture?.depth === depth) {
          if (word === "pngblip") picture.format = "png";
          if (word === "jpegblip") picture.format = "jpeg";
          const cropEdge = ["piccropl", "piccropt", "piccropr", "piccropb"].indexOf(word);
          if (cropEdge >= 0) {
            if (!hasParameter || !Number.isSafeInteger(parameter)) throw new Error("Invalid RTF picture crop");
            picture.crop[cropEdge] = parameter;
          }
          if (word === "picwgoal" || word === "pichgoal") {
            if (!hasParameter || !Number.isSafeInteger(parameter) || parameter <= 0) throw new Error("Invalid RTF picture dimensions");
            if (word === "picwgoal") picture.width = parameter;
            else picture.height = parameter;
          }
          if (word === "picscalex" || word === "picscaley") {
            if (!hasParameter || !Number.isSafeInteger(parameter) || parameter <= 0) throw new Error("Invalid RTF picture scale");
            if (word === "picscalex") picture.scaleX = parameter;
            else picture.scaleY = parameter;
          }
          if (word === "bin") {
            if (!hasParameter || !Number.isSafeInteger(parameter) || parameter <= 0 || position + parameter > size || picture.position >= 0) throw new Error("Invalid RTF picture binary payload");
            picture.position = position; picture.end = position + parameter; picture.binary = true;
          }
        }
        if (word === "uc" && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) unicodeFallback = parameter;
        if (word === "bullet" && (!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable)) yield* text("\u2022");
        if (word === "emdash" && (!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable)) yield* text("\u2014");
        if (word === "u" && hasParameter && Number.isInteger(parameter) && parameter >= -32768 && parameter <= 65535) {
          if (!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable) yield* text(String.fromCharCode(parameter & 0xffff));
          skip = unicodeFallback;
        }
        if (word === "ldblquote" && (!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable)) yield* text("\u201c");
        if (word === "rdblquote" && (!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable)) yield* text("\u201d");
        if (word === "lquote" && (!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable)) yield* text("\u2018");
        if (word === "endash" && (!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable)) yield* text("\u2013");
        if (word === "rquote" && (!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable)) yield* text("\u2019");
        if (word === "colortbl") { colorTableDepth = depth; colorIndex = 0; red = green = blue = 0; }
        if (colorTableDepth && ["red", "green", "blue"].includes(word)) {
          if (!hasParameter || !Number.isInteger(parameter) || parameter < 0 || parameter > 255) throw new Error("Invalid RTF color component");
          if (word === "red") red = parameter;
          else if (word === "green") green = parameter;
          else blue = parameter;
        }
        if (word === "stylesheet") stylesheetDepth = depth;
        if (stylesheetDepth && depth === stylesheetDepth + 1) {
          if ((word === "s" || word === "cs") && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) {
            if (word === "s") hasParagraphStyles = true; styleDefinition = {kind: "style-definition", family: word === "cs" ? "character" : "paragraph", index: parameter}; styleRun = "";
          } else if (styleDefinition) {
            if (word === "loch" || word === "hich" || word === "dbch") styleRun = word;
            else if (word === "rtlch") styleRun = styleRun === "ltr" ? "ltr-rtl" : "rtl";
            else if (word === "ltrch") styleRun = styleRun === "rtl" ? "rtl-ltr" : "ltr";
            const complex = styleRun === "rtl" || styleRun === "ltr-rtl";
            if (word === "snext" && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) styleDefinition = {...styleDefinition, next: parameter};
            else if (["ql", "qc", "qr", "qj", "qd"].includes(word)) styleDefinition = {...styleDefinition, alignment: word === "qd" ? "distribute" : word === "qc" ? "center" : word === "qr" ? "right" : word === "qj" ? "both" : "left"};
            else if (word === "sbasedon" && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) styleDefinition = {...styleDefinition, basedOn: parameter};
            else if ((word === "f" || word === "af") && !complex && styleRun !== "dbch" && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) styleDefinition = {...styleDefinition, font: parameter};
            else if ((word === "fs" || word === "afs") && !complex && styleRun !== "hich" && hasParameter && Number.isSafeInteger(parameter) && parameter > 0) styleDefinition = {...styleDefinition, size: parameter / 2};
            else if (word === "cf" && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) styleDefinition = {...styleDefinition, color: parameter};
            else if ((word === "b" || word === "ab") && !complex && styleRun !== "hich") styleDefinition = {...styleDefinition, bold: !hasParameter || parameter !== 0};
            else if ((word === "i" || word === "ai") && !complex && styleRun !== "hich") styleDefinition = {...styleDefinition, italic: !hasParameter || parameter !== 0};
            else if (word === "kerning" && hasParameter) styleDefinition = {...styleDefinition, autoKerning: parameter !== 0};
          }
        }
        if (word === "fonttbl") fontTableDepth = depth;
        if (word === "deff" && Number.isSafeInteger(parameter) && parameter >= 0) defaultFont = font = parameter;
        if ((word === "f" || word === "af" && !fontTableDepth) && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0 && (!hidden || fontTableDepth)) {
          // Undefined alternate faces must not replace the declared body face.
          if (word === "af" && !(yield {kind: "font-exists", index: parameter})) continue;
          if (complexRun && !fontTableDepth) fontCs = parameter;
          else if (fontTableDepth || languageRun !== 2) font = parameter;
          if (fontTableDepth) { fontName = ""; fontClass = 0; }
        }
        if (fontTableDepth && word === "froman") fontClass = 2;
        if (fontTableDepth && word === "fmodern") fontClass = 1;
        if (["fonttbl", "colortbl", "stylesheet", "info", "pict", "object"].includes(word)) hidden = true;
        if (word === "bin" && Number.isSafeInteger(parameter) && parameter > 0) position += parameter;
        else if (!hidden) {
          if (word === "rtlch") languageRun = 1;
          else if (word === "dbch") languageRun = 2;
          else if (word === "ltrch" || word === "loch" || word === "hich") languageRun = 0;
          if (word === "deflangfe" && hasParameter && rtfLanguages[parameter]) languageAsianId = defaultLanguageAsian = parameter;
          else if ((word === "langfe" || (word === "lang" || word === "alang") && languageRun === 2) && hasParameter && rtfLanguages[parameter]) languageAsianId = parameter;
          if (word === "deflang" && hasParameter && rtfLanguages[parameter]) languageId = defaultLanguage = parameter;
          else if ((word === "lang" || word === "alang") && hasParameter && rtfLanguages[parameter]) {
            if (!languageRun) languageId = parameter;
            else if (languageRun === 1) languageCsId = parameter;
          }
          if (word === "rtlch") complexRun = true;
          else if (word === "ltrch" || word === "loch" || word === "hich" || word === "dbch") complexRun = false;
          if ((word === "s" || word === "cs") && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) {
            const family = word === "cs" ? "character" : "paragraph";
            if (family === "character") {characterStyle = parameter; characterBoldReset = false;}
            else yield {kind: "paragraph-style-select", index: parameter};
            let inherited = false;
            // Writer compares flat input formatting with the selected style. A
            // directly declared bold remains regular unless repeated in the body;
            // an omitted property can inherit through the style's parent.
            if ((pdf || editable) && (yield {kind: "style-read", family, index: parameter, property: "bold"}) === undefined) {
              let parent = yield {kind: "style-read", family, index: parameter, property: "basedOn"};
              // Bound cyclic ancestry without retaining an input-sized visited set.
              for (let remaining = family === "character" ? characterStyleCount : paragraphStyleCount; parent !== undefined && remaining > 0; remaining--) {
                const value = yield {kind: "style-read", family, index: parent, property: "bold"};
                if (value !== undefined) {inherited = value === 1; break;}
                parent = yield {kind: "style-read", family, index: parent, property: "basedOn"};
              }
            }
            if (family === "character") inheritedCharacterBold = inherited; else inheritedBold = inherited;
          }
          if (word === "paperw" || word === "paperh" || word === "pgwsxn" || word === "pghsxn") {
            if (!hasParameter || !Number.isSafeInteger(parameter) || parameter <= 0 || parameter > 288000)
              throw new Error("Invalid RTF page dimension");
            if (word === "paperw") defaultWidth = width = parameter / 20;
            else if (word === "paperh") defaultHeight = height = parameter / 20;
            else if (word === "pgwsxn") width = parameter / 20;
            else height = parameter / 20;
          }
          else if (word === "deftab" && !storyDepth && defaultTabStop !== undefined)
            defaultTabStop = !hasParameter ? 36 : Number.isSafeInteger(parameter) ? parameter / 20 : 0;
          else if (word === "htmautsp") yield {kind: "html-auto-spacing"};
          else if (word === "landscape") defaultLandscape = landscape = true;
          else if (word === "lndscpsxn") landscape = true;
          else if (word === "header" || word === "footer") {
            if (pending) { yield pending; pending = undefined; }
            // Header and footer substreams start at 12pt without the body's font selection.
            // Group storage offsets the index by one to retain it in an unsigned table.
            font = -1;
            color = 0;
            strikeState = 0;
            imprint = undefined;
            italic = false;
            bold = false;
            inheritedBold = false;
            inheritedCharacterBold = false;
            underline = 0;
            fontSize = fontSizeCs = 24;
            storyDepth = depth; storyKind = word; yield { kind: storyKind, active: true };
          }
          else if (["margl", "margr", "margt", "margb", "marglsxn", "margrsxn", "margtsxn", "margbsxn", "headery", "footery"].includes(word) && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) {
            const side = word === "footery" ? "footer" : word === "headery" ? "header" : word.startsWith("margl") ? "left" : word.startsWith("margr") ? "right" : word.startsWith("margt") ? "top" : "bottom";
            if (side !== "header" && side !== "footer" && !word.endsWith("sxn")) defaultMargins[side] = parameter / 20;
            yield {kind: "margin", side, value: parameter / 20};
          }
          else if (word === "trowd" || word === "cell" || word === "row") {
            if (word === "trowd") yield* startSection();
            inRow = word !== "row";
            if (pending) { yield pending; pending = undefined; }
            yield {kind: word === "trowd" ? "row-start" : word === "cell" ? "cell-end" : "row-end"};
          }
          else if (word === "cellx") {
            if (!hasParameter || !Number.isSafeInteger(parameter)) throw new Error("Invalid RTF cell boundary");
            yield {kind: "cell-edge", value: parameter};
          }
          else if (word === "pgnucrm") pageNumberFormat = "upperRoman";
          else if (word === "pgnlcrm") pageNumberFormat = "lowerRoman";
          else if (word === "pgnucltr") pageNumberFormat = "upperLetter";
          else if (word === "pgnlcltr") pageNumberFormat = "lowerLetter";
          else if (word === "pgndec") pageNumberFormat = "decimal";
          else if ((word === "pgnstart" || word === "pgnstarts") && hasParameter && Number.isSafeInteger(parameter) && parameter >= 0) {
            yield {kind: "page-number-start", value: parameter};
          }
          else if (word === "cf" || word === "highlight" || word === "cbpat" || word === "chcbpat" || word === "brdrcf" && borderEdge && borderEdge !== 16) {
            if (!hasParameter || !Number.isSafeInteger(parameter) || parameter < 0) throw new Error("Invalid RTF color reference");
            const selected = parameter === 0 ? 0 : yield { kind: "color-read", index: parameter };
            if (selected === undefined) throw new Error("Invalid RTF color reference");
            if (word === "brdrcf") paragraphBorderColors = paragraphBorderColors.map((value, edge) => borderEdge & (1 << edge) ? selected : value);
            else if (word === "cbpat") { if (parameter !== 0) paragraphFill = selected + 1; }
            else if (word === "chcbpat") shading = parameter === 0 ? 1 : selected + 2;
            else if (word === "highlight") highlight = parameter === 0 ? 0 : selected + 1;
            else color = parameter === 0 ? 0 : selected + 1;
          }
          else if (word === "tx" && hasParameter && Number.isSafeInteger(parameter)) yield {kind: "tab-control", control: word, value: parameter};
          else if (word === "tqc" || word === "tqr" || word === "tqdec" || word === "tldot" || word === "tlul" || word === "tlth" || word === "tlhyph" || word === "tlmdot" || word === "intbl") yield {kind: "tab-control", control: word};
          else if (word === "rtlpar" || word === "ltrpar") direction = word === "rtlpar" ? "rtl" : "ltr";
          else if (word === "qc") alignment = "center";
          else if (word === "qr") alignment = "right";
          // PAGEBB is a flag even with a zero parameter; leading controls are ignored.
          else if (word === "pagebb" && bodyStarted && !storyDepth && !noteDepth) pageBreakBefore = true;
          else if (word === "keep") keepLines = true;
          else if (word === "keepn") keepNext = true;
          else if (word === "outlinelevel" && hasParameter && parameter >= 0 && parameter <= 9) outlineLevel = parameter === 9 ? 0 : parameter + 1;
          else if (word === "fahang") textAlignment = "top";
          else if (word === "facenter") textAlignment = "center";
          else if (word === "faroman") textAlignment = "baseline";
          else if (word === "favar") textAlignment = "bottom";
          else if (word === "faauto" || word === "fafixed") textAlignment = "auto";
          else if (word === "widctlpar") widowControl = true;
          else if (word === "nowidctlpar") widowControl = false;
          else if (word === "brdrt" || word === "brdrb" || word === "brdrl" || word === "brdrr") borderEdge = 1 << ["brdrt", "brdrb", "brdrl", "brdrr"].indexOf(word);
          else if (word.startsWith("clbrdr") || word.startsWith("pgbrdr") || word === "brdrbtw" || word === "brdrbar") borderEdge = 0;
          else if (word === "chbrdr") {
            // Group frames retain the border identity, not a copy of its properties.
            // Bare nested mutations share it; a fresh CHBRDR owns a new frame slot.
            characterBorder = depth * groupSize + groupSize - 1;
            borderEdge = 16;
            yield {kind: "group-write", index: characterBorder, value: Number(noRunBorder)};
          }
          else if (borderEdge === 16 && characterBorder && (word.startsWith("brdr") || word === "brsp")) {
            const key = BigInt((yield {kind: "group-read", index: characterBorder}) ?? 0);
            let border = unpackRunBorder(key);
            if (word === "brdrs" || word === "brdrdb" || word === "brdrdot" || word === "brdrdash") {
              border ??= {width: 1, space: 0, color: "000000"};
              // Retained double borders store both strokes and the equal-width gap.
              const width = border.width / (border.style === "double" ? 3 : 1);
              if (word === "brdrdb") {border.style = "double"; border.width = width * 3;}
              else if (word === "brdrdot" || word === "brdrdash") {border.style = word === "brdrdot" ? "dotted" : "dashed"; border.width = width;}
              else {delete border.style; border.width = width;}
            }
            else if (word === "brdrnone" || word === "brdrnil") border = undefined;
            else if (word === "brdrcf") {
              if (!hasParameter || !Number.isSafeInteger(parameter) || parameter < 0) throw new Error("Invalid RTF color reference");
              const selected = parameter === 0 ? 0 : yield {kind: "color-read", index: parameter};
              if (selected === undefined) throw new Error("Invalid RTF color reference");
              if (border) border.color = selected.toString(16).padStart(6, "0");
            } else if (word === "brsp") {
              if (!hasParameter || !Number.isSafeInteger(parameter) || parameter < 0 || parameter >= 640)
                throw new Error("Invalid RTF character border spacing");
              // Writer converts twips to whole points; retained borders allow 0–31 points.
              if (border) border.space = Math.trunc(parameter / 20);
            }
            else if (word === "brdrw") {
              // RTF uses twips; the retained border stores eighth-point units in one byte.
              const width = parameter === 1 || parameter === 2 ? 1 : Math.trunc(parameter * 2 / 5);
              if (!hasParameter || !Number.isSafeInteger(parameter) || parameter < 0 || width > 255) throw new Error("Invalid RTF character border width");
              if (border) border.width = width / 8 * (border.style === "double" ? 3 : 1);
            }
            // Other character-border properties must not mutate paragraph borders.
            yield {kind: "group-write", index: characterBorder, value: Number(border ? packRunBorder(border) : noRunBorder)};
          }
          else if (word === "brdrw" && borderEdge) {
            if (!hasParameter || !Number.isSafeInteger(parameter) || parameter < 0) throw new Error("Invalid RTF paragraph border width");
            // RTF uses twips; Writer quantizes to eighth-points but retains 1/2-twip hairlines.
            paragraphBorderWidths[Math.log2(borderEdge)] = parameter === 1 || parameter === 2 ? 1 : Math.trunc(parameter * 2 / 5);
          }
          else if (word === "brsp" && borderEdge) {
            if (!hasParameter || !Number.isSafeInteger(parameter) || parameter < 0) throw new Error("Invalid RTF paragraph border spacing");
            // Writer stores border-to-text distance in whole points, independently of width.
            paragraphBorderSpaces[Math.log2(borderEdge)] = Math.trunc(parameter / 20);
          }
          // Four bits each select edges, double lines, dotted lines, and dashed lines.
          else if (word === "brdrs") paragraphBorders = (paragraphBorders | borderEdge) & ~((borderEdge << 4) | (borderEdge << 8) | (borderEdge << 12));
          else if (word === "brdrdb") paragraphBorders = (paragraphBorders | borderEdge | (borderEdge << 4)) & ~((borderEdge << 8) | (borderEdge << 12));
          else if (word === "brdrdot") paragraphBorders = (paragraphBorders | borderEdge | (borderEdge << 8)) & ~((borderEdge << 4) | (borderEdge << 12));
          else if (word === "brdrdash") paragraphBorders = (paragraphBorders | borderEdge | (borderEdge << 12)) & ~((borderEdge << 4) | (borderEdge << 8));
          else if (word === "brdrnone" || word === "brdrnil") paragraphBorders &= ~(borderEdge | (borderEdge << 4) | (borderEdge << 8) | (borderEdge << 12));
          else if (word === "pard") { inheritedBold = false; paragraphBorderWidths.fill(8); paragraphBorderSpaces.fill(0); paragraphBorderColors = [0, 0, 0, 0]; paragraphBorders = borderEdge = 0; paragraphFill = 0; legacySelected = 0; listSelection = listLevel = 0; yield {kind: "tab-control", control: word}; outlineLevel = 0; pageBreakBefore = keepLines = keepNext = widowControl = false; lineSpace = 0; lineMultiple = false; direction = "ltr"; alignment = undefined; textAlignment = undefined; beforeAuto = afterAuto = undefined; contextualSpacing = false; before = after = leftIndent = firstLineIndent = rightIndent = 0; }
          else if (word === "qj") alignment = "both";
          else if (word === "qd") alignment = "distribute";
          else if (word === "ql") alignment = "left";
          else if (word === "li" || word === "lin" || word === "fi" || word === "ri" || word === "rin") {
            if (!hasParameter || !Number.isSafeInteger(Math.abs(parameter) * 2 + 1)) throw new Error("Invalid RTF paragraph indent");
            // Direct LI/LIN and RI/RIN share margins; layout resolves their sides from paragraph direction.
            if (word === "li" || word === "lin") leftIndent = parameter; else if (word === "ri" || word === "rin") rightIndent = parameter; else firstLineIndent = parameter;
          }
          // CONTEXTUALSPACE is a flag: even an explicit zero enables it.
          else if (word === "contextualspace") contextualSpacing = true;
          else if (word === "sbauto") beforeAuto = !hasParameter || parameter !== 0;
          else if (word === "saauto") afterAuto = !hasParameter || parameter !== 0;
          else if (word === "sa" || word === "sb") {
            if (!hasParameter || !Number.isSafeInteger(parameter) || parameter < 0) throw new Error("Invalid RTF paragraph spacing");
            if (word === "sa") after = parameter;
            else before = parameter;
          }
          else if (word === "sl" || word === "slmult") {
            if (!hasParameter || !Number.isInteger(parameter) || Math.abs(parameter) > 2147483647) throw new Error("Invalid RTF line spacing");
            if (word === "sl") lineSpace = parameter;
            else lineMultiple = parameter > 0;
          }
          else if ((word === "expnd" || word === "expndtw") && hasParameter) {
            const spacing = parameter * (word === "expnd" ? 5 : 1);
            if (!Number.isInteger(spacing) || spacing < -2147483648 || spacing > 2147483647) throw new Error("Invalid RTF character spacing");
            characterSpacing = spacing;
          }
          else if (word === "charscalex" && hasParameter) horizontalScale = parameter >= 1 && parameter <= 600 ? parameter : 100;
          else if (word === "kerning" && hasParameter) autoKerning = parameter !== 0;
          else if (word === "caps") { caps = !hasParameter || parameter !== 0; if (!caps) smallCaps = false; }
          else if (word === "b" || word === "ab") {
            if (complexRun) boldCs = !hasParameter || parameter !== 0;
            else {bold = !hasParameter || parameter !== 0; boldReset = !bold; characterBoldReset = !bold;}
          }
          else if (word === "sub") script = 2;
          else if (word === "super") script = 1;
          else if (word === "nosupersub") script = 0;
          else if (word === "up" || word === "dn") {
            if (!hasParameter || !Number.isSafeInteger(Math.abs(parameter) * 2 + 1)) throw new Error("Invalid RTF text position");
            textPosition = word === "up" ? parameter : -parameter;
          }
          else if (word === "impr") imprint = !hasParameter || parameter !== 0;
          else if (word === "strike" || word === "striked") {
            // Each mode retains its value; the first property keeps its place even when off.
            // Low bits hold enabled modes, and the shifted first mode records precedence.
            const bit = word === "striked" ? 2 : 1;
            if (!strikeState) strikeState = bit << 2;
            strikeState = hasParameter && parameter === 0 ? strikeState & ~bit : strikeState | bit;
          }
          else if (word === "i" || word === "ai") {
            if (complexRun) italicCs = !hasParameter || parameter !== 0;
            else italic = !hasParameter || parameter !== 0;
          }
          else if (word === "ulw") underline = 3;
          else if (word === "ul" || word === "uldb" || word === "ulwave") underline = hasParameter && parameter === 0 ? 0 : word === "ulwave" ? 4 : word === "uldb" ? 2 : 1;
          else if (word === "ulnone") underline = 0;
          else if ((word === "fs" || word === "afs") && Number.isSafeInteger(parameter) && parameter > 0) {
            if (complexRun) fontSizeCs = parameter; else fontSize = parameter;
          }
          else if (word === "scaps") { smallCaps = !hasParameter || parameter !== 0; if (!smallCaps) caps = false; }
          else if (word === "outl") outline = !hasParameter || parameter !== 0;
          else if (word === "shad") shadow = !hasParameter || parameter !== 0;
          else if (word === "v") runHidden = !hasParameter || parameter !== 0;
          else if (word === "plain") { characterStyle = undefined; characterBoldReset = inheritedCharacterBold = false; boldReset = true; characterBorder = 0; if (borderEdge === 16) borderEdge = 0; runHidden = undefined; if (languageCsId) languageCsId = 1081; languageId = defaultLanguage; languageAsianId = defaultLanguageAsian; languageRun = 0; boldCs = italicCs = false; fontCs = -1; complexRun = false; outline = undefined; caps = undefined; shadow = undefined; smallCaps = undefined; autoKerning = true; characterSpacing = undefined; horizontalScale = undefined; bold = false; italic = false; strikeState = 0; imprint = undefined; underline = 0; script = 0; textPosition = 0; fontSize = fontSizeCs = 24; font = defaultFont; color = highlight = shading = 0; }
          else if ((word === "page" || word === "column") && !resultDepth) {
            if (!storyDepth && defaultTabStop !== undefined) {
              yield {kind: "default-tab-stop", value: defaultTabStop};
              defaultTabStop = undefined;
            }
            if (pending) { yield pending; pending = undefined; }
            yield { kind: word === "column" && columnCount > 1 ? "column-break" : "page-break" };
          }
          else if (word === "sect" && !storyDepth && !noteDepth && !resultDepth) {
            // A section closes its body paragraph, but an existing PAR already did so.
            if (!paragraphStart) yield* text("\n", undefined, true);
            yield {kind: "page-size", value: {width, height, orientation: landscape ? "landscape" : "portrait", pageNumberFormat, columnCount, columnSeparator, columnGap, columnGaps: columnGaps.slice(), columnWidths: columnWidths.slice()}};
            yield {kind: "section-end"};
            pendingSection = true;
          }
          else if (word === "sectd") {
            pageNumberFormat = "decimal";
            width = defaultWidth; height = defaultHeight; landscape = defaultLandscape; columnCount = 1; columnSeparator = false; columnGap = 36; selectedColumn = 0; columnGaps = []; columnWidths = []; sectionType = "nextPage";
            for (const side of ["left", "right", "top", "bottom"] as const)
              yield {kind: "margin", side, value: defaultMargins[side]};
          }
          else if (word === "cols" && hasParameter) columnCount = Math.max(1, parameter);
          else if (word === "linebetcol") columnSeparator = true;
          else if (word === "colsx" && hasParameter) columnGap = Math.max(0, parameter) / 20;
          else if (word === "colno" && hasParameter) selectedColumn = parameter;
          else if ((word === "colsr" || word === "colw") && hasParameter && selectedColumn > 0 && selectedColumn <= columnCount) {
            // Each usable column needs at least one twip; bound sparse metadata too.
            if (selectedColumn > Math.floor(width * 20)) throw new Error("Invalid RTF column index");
            const values = word === "colw" ? columnWidths : columnGaps;
            while (values.length < selectedColumn) values.push(0);
            values[selectedColumn - 1] = Math.max(0, parameter) / 20;
          }
          else if (word === "sbkpage") sectionType = "nextPage";
          else if (word === "sbkodd") sectionType = "oddPage";
          else if (word === "sbkeven") sectionType = "evenPage";
          else if (word === "sbknone") sectionType = "continuous";
          else if (word === "par" || word === "line") yield* text("\n", undefined, word === "par");
          else if (word === "tab") yield* text("\t");
          else if (word === "chpgn" && (pdf || editable)) yield* text("1", "PAGE");
        }
      } else if (skip && symbol !== 13 && symbol !== 10) skip--;
      else if ((!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable) && symbol === 126) yield* text("\u00a0");
      else if ((!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable) && symbol === 95) yield* text("\u2011");
      else if ((!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable) && symbol === 45) yield* text("\u00ad");
    } else if (picture?.depth === depth && byte !== 32 && byte !== 9 && byte !== 13 && byte !== 10) {
      if (picture.binary) throw new Error("Invalid RTF picture trailing payload");
      if (picture.position < 0) picture.position = position - 1;
      picture.end = position;
    } else if (skip && byte !== 13 && byte !== 10) {
      skip--;
    } else if (generatorDepth && byte !== undefined && byte !== 13 && byte !== 10) {
      if (generatorPrefix.length < 9) generatorPrefix += latin1[byte]!;
    } else if (instructionDepth && byte !== undefined && byte !== 13 && byte !== 10) {
      yield* text(latin1[byte]!);
    } else if (colorTableDepth && byte === 59) {
      yield { kind: "color-write", index: colorIndex++, value: red * 65536 + green * 256 + blue };
      red = green = blue = 0;
    } else if (fontTableDepth && byte !== undefined) {
      if (byte === 59) {
        let family = fontClass;
        try { family = docxFontFamilies.indexOf(docxRunFont(fontName) ?? "Helvetica"); } catch { /* Unknown names use the declared RTF family. */ }
        yield { kind: "font-write", index: font, value: family, name: fontName.trim() };
        fontName = "";
      } else if (byte !== 13 && byte !== 10 && fontName.length < 128) fontName += latin1[byte]!;
    } else if ((!hidden || uriInstructionDepth || levelTextDepth || legacyAffixDepth || stylesheetDepth && !!editable) && byte !== undefined && byte !== 13 && byte !== 10) yield* text(latin1[byte]!);
  }
  yield* finishSpace();
  if (bookmarkDepth) throw new Error("Truncated RTF bookmark");
  if (annotationDepth || commentDepth) throw new Error("Truncated RTF annotation");
  if (noteDepth) throw new Error("Truncated RTF footnote group");
  if (picture?.format) throw new Error("Truncated RTF picture group");
  if (pending) yield pending;
  if (defaultTabStop !== undefined) yield {kind: "default-tab-stop", value: 0};
  // The final section keeps its authored axes, including in landscape.
  yield {kind: "page-size", value: {width, height, orientation: landscape ? "landscape" : "portrait", pageNumberFormat, columnCount, columnSeparator, columnGap, columnGaps, columnWidths}};
}

/** Bookmark-text REF only; page, number and other switches remain opaque. */
function rtfReferenceInstruction(instruction: string): string | undefined {
  if (instruction.length > 256 || instruction.includes("\0")) return;
  const source = instruction.trim();
  if (source.slice(0, 3).toUpperCase() !== "REF" || !source[3] || source[3]!.trim()) return;
  let offset = 3;
  while (offset < source.length && !source[offset]!.trim()) offset++;
  const quoted = source[offset] === '"';
  if (quoted) offset++;
  let name = "";
  while (offset < source.length && (quoted ? source[offset] !== '"' : !!source[offset]!.trim())) {
    const char = source[offset++]!;
    if (char === "\\" || char === '"') return;
    name += char;
  }
  if (!name || quoted && source[offset++] !== '"') return;
  const switches = docxFieldWords(source.slice(offset));
  if (switches.length && !(switches.length === 1 && switches[0] === "\\h")) return;
  return name;
}
