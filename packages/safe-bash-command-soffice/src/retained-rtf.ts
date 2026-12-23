import {docxTextAlignments, type DocxTextAlignment} from "./docx-text-alignment.js";
import {docxPageNumberFormats} from "./docx-page-size.js";
import {rtfDocxStyle, rtfDocxStylesPrefix, type RtfStyle} from "./rtf-styles.js";
import {RetainedRtfReferences} from "./retained-rtf-references.js";
import {noRunBorder, unpackRunBorder} from "./docx-run-border.js";
import {rtfRevisionDate} from "./rtf-revisions.js";
import {SpanMap} from "./retained-office-xml.js";
import {RetainedDocxBookmarks} from "./retained-docx-bookmarks.js";
import type {DocxDocumentField} from "./docx-body-fields.js";
import {rtfLanguages} from "./rtf-languages.js";
import {docxDisplayUppercase} from "./docx-small-caps.js";
import {docxRunWidth} from "./docx-run-size.js";
import type {RtfList} from "./rtf-lists.js";
import {RetainedDocxComments, type RetainedComment} from "./retained-docx-comments.js";
import {RetainedRtfComments} from "./retained-rtf-comment-import.js";
import {RtfPdfEndnote} from "./rtf-pdf-endnote.js";
import {RtfPdfFootnote} from "./rtf-pdf-footnote.js";
import {footnoteHeight, type FootnoteLine} from "./docx-footnotes.js";
import type {DocxRuby} from "./docx-ruby.js";
import { readJpegMetadataFromSource } from "@poe-code/image-ast";
import type { DocxLineSpacing } from "./docx-line-spacing.js";
import {docxTabAlignments, type DocxTabStop} from "./docx-tab-stops.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import { docxFontFamilies } from "./docx-run-font.js";
import { docxFontDescent, docxParagraphAscent, docxPosition, rtfSuperscript, rtfSubscript } from "./docx-font-height.js";
import { DocxStoryContent, type DocxStories } from "./docx-stories.js";
import { RetainedSpans } from "./retained-spans.js";
import { rtfPictureHex, rtfPictureSize } from "./rtf-picture.js";
import {rtfParagraphBox} from "./rtf-paragraph-borders.js";
import { rtfTextSteps } from "./rtf-text.js";
import {rtfColumns} from "./rtf-columns.js";
import {docxNotesPrefix, rtfDocxNote} from "./rtf-docx-notes.js";
import {rtfHtmlNote} from "./rtf-html-notes.js";

import type { RetainedTable, RetainedTextSnapshot } from "./retained-blocks.js";

/** One shared bounded metadata cache covers every input in an invocation. */
export class RetainedRtfText {
  // RTF defaults to doNotUseHTMLParagraphAutoSpacing; HTMAUTSP clears it.
  addParaTableSpacing = true;
  referencePages: SpanMap | undefined;
  hasPageReferences = false;
  pageReferencesChanged = false;
  private readonly borderRuns: IntegerTable;
  private readonly revisionRuns: IntegerTable;
  private readonly referenceRuns: IntegerTable;
  readonly bodyGlyphOriginOffset = 0.1;
  defaultTabStop?: number;
  private readonly tabDefinitions: IntegerTable;
  private readonly paragraphTabs: IntegerTable;
  private readonly namedCharacters: IntegerTable;
  private readonly namedParagraphs: IntegerTable;
  private tabCount = 0;
  readonly stories = {header: [], footer: [], margins: {left: 72, right: 72, top: 72, bottom: 72, header: 36, footer: 36}};
  private readonly pdfNotes: IntegerTable;
  private readonly endnoteBlocks: IntegerTable;
  private readonly commentRecords: RetainedDocxComments;
  private readonly bookmarkRecords: RetainedDocxBookmarks;
  private readonly spacing: IntegerTable;
  private readonly lineSpacings: IntegerTable;
  private readonly keptLines: IntegerTable;
  private readonly keptNext: IntegerTable;
  private readonly widows: IntegerTable;
  private readonly paragraphBorders: IntegerTable;
  private readonly paragraphBorderWidths: IntegerTable;
  private readonly paragraphBorderSpaces: IntegerTable;
  private readonly paragraphBorderColors: IntegerTable;
  private readonly paragraphFills: IntegerTable;
  private readonly hiddenMarks: IntegerTable;
  private readonly outlines: IntegerTable;
  hasKeepNext = false;
  hasKeepLines = false;
  private readonly groups: IntegerTable;
  private readonly lists: IntegerTable;
  private readonly pages: IntegerTable;
  private readonly blocks: IntegerTable;
  private readonly indents: IntegerTable;
  private readonly runs: IntegerTable;
  private readonly margins: IntegerTable;
  private readonly sectionGeometry: IntegerTable;
  private readonly images: IntegerTable;
  private readonly inlineImages: IntegerTable;
  private readonly storySections: IntegerTable;
  private readonly pageSizes: IntegerTable;
  private readonly columnGaps: IntegerTable;
  private readonly columnWidths: IntegerTable;
  private readonly cells: IntegerTable;
  private readonly cellWidths: IntegerTable;
  private cellCount = 0;
  private readonly dropdowns: IntegerTable;
  private readonly dropdownRuns: IntegerTable;
  private dropdownCount = 0;
  private readonly documentFields: IntegerTable;
  private readonly fieldRuns: IntegerTable;
  private readonly rubyRuns: IntegerTable;
  private readonly sequenceRuns: IntegerTable;
  private readonly noteReferences: IntegerTable;
  private readonly noteParts: IntegerTable;
  private fieldCount = 0;
  private readonly uris: IntegerTable;
  private uriCount = 0;
  private runCount = 0;
  private page = 0;
  private count = 0;
  constructor(private readonly storage: PagedStorage, private readonly signal: AbortSignal) {
    this.tabDefinitions = new IntegerTable(storage);
    this.paragraphTabs = new IntegerTable(storage);
    this.namedCharacters = new IntegerTable(storage);
    this.namedParagraphs = new IntegerTable(storage);
    this.pdfNotes = new IntegerTable(storage);
    this.endnoteBlocks = new IntegerTable(storage);
    this.commentRecords = new RetainedDocxComments(storage, signal);
    this.revisionRuns = new IntegerTable(storage);
    this.borderRuns = new IntegerTable(storage);
    this.referenceRuns = new IntegerTable(storage);
    this.bookmarkRecords = new RetainedDocxBookmarks(storage, signal);
    this.spacing = new IntegerTable(storage);
    this.lineSpacings = new IntegerTable(storage);
    this.keptLines = new IntegerTable(storage);
    this.keptNext = new IntegerTable(storage);
    this.widows = new IntegerTable(storage);
    this.paragraphBorders = new IntegerTable(storage);
    this.paragraphBorderWidths = new IntegerTable(storage);
    this.paragraphBorderSpaces = new IntegerTable(storage);
    this.paragraphBorderColors = new IntegerTable(storage);
    this.paragraphFills = new IntegerTable(storage);
    this.hiddenMarks = new IntegerTable(storage);
    this.outlines = new IntegerTable(storage);
    this.indents = new IntegerTable(storage);
    this.pageSizes = new IntegerTable(storage);
    this.columnGaps = new IntegerTable(storage);
    this.columnWidths = new IntegerTable(storage);
    this.cells = new IntegerTable(storage); this.cellWidths = new IntegerTable(storage);
    this.sectionGeometry = new IntegerTable(storage);
    this.margins = new IntegerTable(storage); this.images = new IntegerTable(storage);
    this.inlineImages = new IntegerTable(storage);
    this.uris = new IntegerTable(storage);
    this.dropdowns = new IntegerTable(storage);
    this.dropdownRuns = new IntegerTable(storage);
    this.documentFields = new IntegerTable(storage);
    this.fieldRuns = new IntegerTable(storage);
    this.rubyRuns = new IntegerTable(storage);
    this.sequenceRuns = new IntegerTable(storage);
    this.noteReferences = new IntegerTable(storage);
    this.noteParts = new IntegerTable(storage);
    this.storySections = new IntegerTable(storage);
    this.lists = new IntegerTable(storage);
    this.groups = new IntegerTable(storage); this.pages = new IntegerTable(storage); this.blocks = new IntegerTable(storage); this.runs = new IntegerTable(storage);
  }
  async retain(position: number, size: number, pdf = false, html = false, docx = false, txt = false, referencePages?: SpanMap): Promise<RetainedTextSnapshot> {
    const { storage, signal, groups, pages, blocks, runs } = this;
    this.addParaTableSpacing = true;
    let trackRevisions = false;
    this.referencePages = referencePages; this.hasPageReferences = false; this.pageReferencesChanged = false;
    if (pdf || docx) this.defaultTabStop = 36;
    else delete this.defaultTabStop;
    const margins = {...this.stories.margins};
    let pageWidth = 612, pageHeight = 792, pdfNote: RtfPdfFootnote | undefined;
    let pdfEndnote: RtfPdfEndnote | undefined, endnotesStarted = false, endnoteCount = 0, endnoteCursor = 0;
    const endnoteText = new IntegerTable(storage);
    let paragraphNotes: FootnoteLine[] = [];
    const stories: DocxStories<never> = {bodyFontMetrics: true, header: [], footer: [], margins};
    let story: DocxStoryContent | undefined, storyFirstLine = true, footerLineDescent = 0;
    let storyKind: "header" | "footer" = "header";
    let storyLineSpacing: DocxLineSpacing | undefined;
    let storyAlignment: "left" | "center" | "right" = "left";
    const revisionAuthors = new IntegerTable(storage), authorSpans = new RetainedSpans(storage, signal);
    let firstAuthorSpan = 0;
    let runRevision: {kind: "insertion" | "deletion"; id: number; author: number; date: number} | undefined;
    const fontNames = new IntegerTable(storage);
    const fonts = new IntegerTable(storage), colors = new IntegerTable(storage), links = new IntegerTable(storage);
    const fieldIds = new IntegerTable(storage);
    let runDocumentField = 0, runDropdown = 0;
    const dropdownIds = new IntegerTable(storage), entries = new IntegerTable(storage);
    const entrySpans = new RetainedSpans(storage, signal);
    let firstEntrySpan = 0, entryCount = 0;
    const uriSpans = new RetainedSpans(storage, signal);
    const noteSpans = {footnote: new RetainedSpans(storage, signal), endnote: new RetainedSpans(storage, signal)};
    let noteKind: "footnote" | "endnote" = "footnote";
    let firstUriSpan = 0, runUri = 0;
    const bookmarkNames = new RetainedSpans(storage, signal), bookmarkPoints = new RetainedSpans(storage, signal);
    let firstBookmarkName = 0, firstBookmarkPoint = 0;
    const firstPage = this.page, firstBlock = this.count;
    let sectionNumberFormat = "decimal";
    let sectionBlock = firstBlock, pageOrientation = 0n, sectionParity = 0n, sectionColumns = 1, sectionGap = 36;
    let sectionGaps: readonly number[] = [], sectionWidths: readonly number[] = [], sectionSeparator = false;
    const saveSection = async () => {
      const at = BigInt(sectionBlock * 11);
      await this.pageSizes.set(at, BigInt(Math.round(pageWidth * 20)));
      await this.pageSizes.set(at + 1n, BigInt(Math.round(pageHeight * 20)));
      await this.pageSizes.set(at + 2n, pageOrientation);
      await this.pageSizes.set(at + 3n, sectionParity);
      await this.pageSizes.set(at + 4n, BigInt(firstBlock));
      await this.pageSizes.set(at + 5n, BigInt(sectionColumns));
      await this.pageSizes.set(at + 6n, BigInt(Math.round(sectionGap * 20)));
      await this.pageSizes.set(at + 7n, BigInt(sectionGaps.length));
      await this.pageSizes.set(at + 8n, BigInt(sectionWidths.length));
      await this.pageSizes.set(at + 9n, sectionSeparator ? 1n : 0n);
      await this.pageSizes.set(at + 10n, BigInt(docxPageNumberFormats.indexOf(sectionNumberFormat)));
      for (const [index, width] of sectionWidths.entries()) {
        signal.throwIfAborted();
        await this.columnWidths.set((BigInt(sectionBlock) << 32n) + BigInt(index), BigInt(Math.round(width * 20)));
      }
      for (const [index, gap] of sectionGaps.entries()) {
        signal.throwIfAborted();
        await this.columnGaps.set((BigInt(sectionBlock) << 32n) + BigInt(index), BigInt(Math.round(gap * 20)));
      }
      for (const [index, side] of (["left", "right", "top", "bottom", "header", "footer"] as const).entries())
        await this.margins.set(BigInt(sectionBlock * 7 + index), BigInt(Math.round(margins[side] * 20)));
    };
    let pageNumberStart: number | undefined;
    const encoder = new TextEncoder(), buffer = new Uint8Array(4096);
    let sourcePage = -1, sourceBytes = new Uint8Array(), used = 0, length = 0;
    let paragraphFill = 0, paragraphBorders = 0;
    let paragraphBorderWidths: readonly number[] = [];
    let paragraphBorderSpaces: readonly number[] = [];
    let paragraphBorderColors: readonly number[] = [];
    let leftIndent = 0, firstLineIndent = 0, rightIndent = 0;
    let start: number | undefined, end = 0, work = 0, firstRun = this.runCount;
    let outlineLevel = 0;
    let beforeAuto: boolean | undefined, afterAuto: boolean | undefined, contextualSpacing = false;
    let textAlignment: DocxTextAlignment | undefined;
    let before = 0, after = 0, pageBreakBefore = false, keepLines = false, keepNext = false, widowControl = false;
    let lineSpacing: DocxLineSpacing | undefined;
    let direction: "ltr" | "rtl" = "ltr";
    let alignment: "left" | "center" | "right" | "both" | "distribute" | undefined;
    let runCharacterStyle: number | undefined, runCharacterBoldReset: boolean | undefined;
    let runBoldReset: boolean | undefined;
    let runScript = 0, runExpandedSpace = false, runAutoKerning = true, runStart = 0, runSize = 12, runSizeCs = 12, runRise = 0, runPosition = 0, runBold = false, runItalicCs = false, runBoldCs = false, runItalic = false, runStrike: boolean | "double" = false, runUnderline = 0, runFont = 0, runColor = 0, runHighlight = 0, runShading = 0;
    let runCharacterSpacing: number | undefined;
    let runHorizontalScale: number | undefined;
    let runLanguageAsian = 0, runBorder = 0;
    let runLanguage = 0, runLanguageCsId = 0;
    let runSmallCaps: boolean | undefined;
    let runHidden: boolean | undefined;
    let runOutline: boolean | undefined;
    let runImprint: boolean | undefined;
    let runFontPosition = 0, runFontSize = 0, runFontPositionCs = 0, runFontSizeCs = 0;
    let runCaps: boolean | undefined;
    let runReference: {id: number; target: string} | undefined;
    let runShadow: boolean | undefined;
    let runSequence: Extract<DocxDocumentField, {name: "sequence"}> | undefined;
    let runFormField = 0;
    let runRuby: DocxRuby | undefined;
    let runField: "PAGE" | "NUMPAGES" | undefined;
    let runFieldFormat: string | undefined;
    const finishRun = async (empty = false) => {
      if (runStart === length && !empty) return;
      if (runReference) {
        const bytes = encoder.encode(JSON.stringify(runReference));
        await this.referenceRuns.set(BigInt(this.runCount * 3), BigInt(await storage.append(bytes)));
        await this.referenceRuns.set(BigInt(this.runCount * 3 + 1), BigInt(bytes.length));
        if (pdf) {
          const uri = encoder.encode(`#${runReference.target}`);
          await this.referenceRuns.set(BigInt(this.runCount * 3 + 2), BigInt(await storage.append(uri)));
        }
      }
      if (runDropdown) await this.dropdownRuns.set(BigInt(this.runCount), BigInt(runDropdown));
      if (runSequence) {
        const bytes = encoder.encode(JSON.stringify(runSequence)), position = storage.allocate(bytes.length);
        await storage.write(position, bytes);
        const row = BigInt(this.runCount * 3);
        await this.sequenceRuns.set(row, BigInt(runSequence.id));
        await this.sequenceRuns.set(row + 1n, BigInt(position));
        await this.sequenceRuns.set(row + 2n, BigInt(bytes.length));
      }
      if (runDocumentField) await this.fieldRuns.set(BigInt(this.runCount), BigInt(runDocumentField));
      if (runRuby) {
        const row = BigInt(this.runCount * 4);
        await this.rubyRuns.set(row, BigInt(runRuby.id));
        await this.rubyRuns.set(row + 1n, runRuby.annotation ? 1n : 0n);
        await this.rubyRuns.set(row + 2n, BigInt(["center", "distributeLetter", "distributeSpace", "left", "right"].indexOf(runRuby.alignment)));
        await this.rubyRuns.set(row + 3n, BigInt(runRuby.baseSize! * 2));
      }
      if (runRevision) {
        const row = BigInt(this.runCount * 4), author = BigInt(runRevision.author * 2);
        await this.revisionRuns.set(row, BigInt(runRevision.id * 4 + Number(runRevision.kind === "deletion") * 2 + Number(pdf)));
        await this.revisionRuns.set(row + 1n, await revisionAuthors.get(author) ?? 0n);
        await this.revisionRuns.set(row + 2n, await revisionAuthors.get(author + 1n) ?? 0n);
        await this.revisionRuns.set(row + 3n, BigInt(runRevision.date));
      }
      if (runBorder) await this.borderRuns.set(BigInt(this.runCount), BigInt(runBorder));
      if (docx && runCharacterStyle !== undefined) {
        const key = BigInt(runCharacterStyle) * 4n + 2n, at = BigInt(this.runCount * 2);
        await this.namedCharacters.set(at, await styleDefinitions.get(key) ?? 0n);
        await this.namedCharacters.set(at + 1n, await styleDefinitions.get(key + 1n) ?? 0n);
      }
      const row = BigInt(this.runCount++ * 24);
      await runs.set(row, BigInt(runStart)); await runs.set(row + 1n, BigInt(length));
      await runs.set(row + 2n, BigInt(Math.round(runSize * 20))); // Bits 26–28 retain an explicit page-field format; zero inherits the section.
      await runs.set(row + 3n, (BigInt(docxPageNumberFormats.indexOf(runFieldFormat ?? "") + 1) << 26n) | (runCharacterBoldReset ? 33554432n : 0n) | (runBoldReset ? 16777216n : 0n) | (runHidden === undefined ? 0n : runHidden ? 65536n : 131072n) | (runOutline === undefined ? 0n : runOutline ? 4096n : 2048n) | (runItalicCs ? 8388608n : 0n) | (runBoldCs ? 4194304n : 0n) | (runBold ? 1n : 0n) | (runAutoKerning ? 2n : 0n) | (runExpandedSpace ? 4n : 0n) | (BigInt(runScript) << 4n) | (runImprint === true ? 16384n : runImprint === false ? 32768n : 0n) | (runSmallCaps === undefined ? 0n : runSmallCaps ? 1024n : 512n) | (runCaps === undefined ? 0n : runCaps ? 192n : 64n) | (runShadow === true ? 1048576n : runShadow === false ? 2097152n : 0n));
      await runs.set(row + 4n, BigInt(runFont));
      await runs.set(row + 5n, runItalic ? 1n : 0n);
      await runs.set(row + 6n, BigInt(runColor));
      await runs.set(row + 7n, runStrike === "double" ? 2n : runStrike ? 1n : 0n);
      await runs.set(row + 8n, BigInt(runUnderline));
      await runs.set(row + 9n, BigInt(Math.round(Math.abs(runRise) * 20) * 2 + (runRise < 0 ? 1 : 0)));
      // 1/2 are page fields; larger values retain form field identity and state.
      await runs.set(row + 10n, runFormField ? BigInt(runFormField) : runField === "PAGE" ? 2n : runField === "NUMPAGES" ? 1n : 0n);
      await runs.set(row + 11n, BigInt(runUri));
      await runs.set(row + 12n, BigInt(runHighlight));
      await runs.set(row + 23n, BigInt(runShading));
      await runs.set(row + 13n, BigInt(runFontPosition)); await runs.set(row + 14n, BigInt(runFontSize));
      await runs.set(row + 15n, runCharacterSpacing === undefined ? 0n : BigInt(Math.abs(runCharacterSpacing) * 2 + (runCharacterSpacing < 0 ? 2 : 1)));
      await runs.set(row + 16n, BigInt(runHorizontalScale ?? 0));
      await runs.set(row + 17n, BigInt(Math.abs(runPosition) * 2 + (runPosition < 0 ? 1 : 0)));
      await runs.set(row + 20n, BigInt(runSizeCs * 2));
      await runs.set(row + 18n, BigInt(runFontPositionCs)); await runs.set(row + 19n, BigInt(runFontSizeCs));
      await runs.set(row + 21n, BigInt(runLanguageAsian * 65536 + runLanguage));
      await runs.set(row + 22n, BigInt(runLanguageCsId));
      runStart = length;
    };
    const flush = async () => {
      if (!used) return;
      signal.throwIfAborted();
      const at = storage.allocate(used);
      await storage.write(at, buffer.subarray(0, used));
      await pages.set(BigInt(this.page++), BigInt(at)); used = 0;
    };
    let inRow = false, tableBlock: number | undefined, rowFirst = 0, columnCount = 0, edge = 0;
    const sequenceCounters = new SpanMap(storage, signal);
    const listState = new IntegerTable(storage);
    const listDefinitions = new IntegerTable(storage);
    let list: RtfList | undefined;
    let labelOffset = 0;
    const tabGroups = new IntegerTable(storage);
    const styleDefinitions = new IntegerTable(storage), styleSpans = new RetainedSpans(storage, signal);
    const styleProperties = new IntegerTable(storage);
    let selectedStyle = 0, paragraphStyle: number | undefined;
    let tabDepth = 0, tabHead = 0, tabAlignment = 0, tabLeader = 0, paragraphTabHead: number | undefined;
    const paragraph = async (pageBreak: boolean | "before" | "column" = false, paragraphMarkHidden = false) => {
      if (pageBreak) start = end = length;
      if (start === undefined) return;
      await finishRun();
      if (paragraphNotes.length) {
        const bytes = encoder.encode(JSON.stringify(paragraphNotes)), at = storage.allocate(bytes.length);
        for (let offset = 0; offset < bytes.length; offset += 4096) {
          signal.throwIfAborted();
          await storage.write(at + offset, bytes.subarray(offset, offset + 4096));
        }
        await this.pdfNotes.set(BigInt(this.count * 2), BigInt(at));
        await this.pdfNotes.set(BigInt(this.count * 2 + 1), BigInt(bytes.length));
        paragraphNotes = [];
      }
      if (!inRow && !pageBreak) {
        if (list) {
          const key = BigInt(list.id) * 2n;
          let position = await listDefinitions.get(key), size = await listDefinitions.get(key + 1n);
          if (position === undefined) {
            for (const level of list.levels) if (level.font !== undefined) {
              const position = Number(await fontNames.get(BigInt(level.font * 2)) ?? 0n), size = Number(await fontNames.get(BigInt(level.font * 2 + 1)) ?? 0n);
              if (size) level.sourceFontFamily = new TextDecoder().decode(await storage.read(position, size));
            }
            const bytes = encoder.encode(JSON.stringify(list.levels));
            position = BigInt(storage.allocate(bytes.length)); size = BigInt(bytes.length);
            for (let offset = 0; offset < bytes.length; offset += 4096) {
              signal.throwIfAborted();
              await storage.write(Number(position) + offset, bytes.subarray(offset, offset + 4096));
            }
            await listDefinitions.set(key, position); await listDefinitions.set(key + 1n, size);
          }
          await this.lists.set(BigInt(this.count * 5), BigInt(list.id));
          await this.lists.set(BigInt(this.count * 5 + 1), BigInt(list.level));
          await this.lists.set(BigInt(this.count * 5 + 2), BigInt(list.number));
          await this.lists.set(BigInt(this.count * 5 + 3), position);
          await this.lists.set(BigInt(this.count * 5 + 4), size!);
        }
        if (docx) {
          const key = BigInt(paragraphStyle ?? selectedStyle) * 4n;
          const position = await styleDefinitions.get(key), size = await styleDefinitions.get(key + 1n);
          if (position !== undefined && size !== undefined) {
            await this.namedParagraphs.set(BigInt(this.count * 2), position);
            await this.namedParagraphs.set(BigInt(this.count * 2 + 1), size);
          }
        }
        if (paragraphTabHead) await this.paragraphTabs.set(BigInt(this.count), BigInt(paragraphTabHead));
        if (outlineLevel) await this.outlines.set(BigInt(this.count), BigInt(outlineLevel));
        if (paragraphMarkHidden) await this.hiddenMarks.set(BigInt(this.count), 1n);
        if (paragraphBorders) {
          await this.paragraphBorders.set(BigInt(this.count), BigInt(paragraphBorders));
          for (let edge = 0; edge < 4; edge++) if (paragraphBorders & (1 << edge)) {
            await this.paragraphBorderWidths.set(BigInt(this.count * 4 + edge), BigInt(paragraphBorderWidths[edge] ?? 8));
            if (paragraphBorderSpaces[edge]) await this.paragraphBorderSpaces.set(BigInt(this.count * 4 + edge), BigInt(paragraphBorderSpaces[edge]!));
            if (paragraphBorderColors[edge]) await this.paragraphBorderColors.set(BigInt(this.count * 4 + edge), BigInt(paragraphBorderColors[edge]!));
          }
        }
        if (paragraphFill) await this.paragraphFills.set(BigInt(this.count), BigInt(paragraphFill));
        if (widowControl) await this.widows.set(BigInt(this.count), 1n);
        if (keepNext) { await this.keptNext.set(BigInt(this.count), 1n); this.hasKeepNext = true; }
        if (keepLines) { await this.keptLines.set(BigInt(this.count), 1n); this.hasKeepLines = true; }
        await this.indents.set(BigInt(this.count * 3), BigInt(Math.abs(leftIndent) * 2 + (leftIndent < 0 ? 1 : 0)));
        await this.indents.set(BigInt(this.count * 3 + 1), BigInt(Math.abs(firstLineIndent - labelOffset) * 2 + (firstLineIndent - labelOffset < 0 ? 1 : 0)));
        await this.indents.set(BigInt(this.count * 3 + 2), BigInt(Math.abs(rightIndent) * 2 + (rightIndent < 0 ? 1 : 0)));
      }
      if (endnotesStarted && !pageBreak) await this.endnoteBlocks.set(BigInt(this.count), 1n);
      const target = inRow ? this.cells : blocks;
      if (!inRow) {
        await this.lineSpacings.set(BigInt(this.count), lineSpacing ? BigInt(lineSpacing.line) * 4n + (lineSpacing.rule === "exact" ? 1n : lineSpacing.rule === "atLeast" ? 2n : 0n) : 0n);
        // Low bits retain absent, enabled and disabled automatic spacing separately from authored twips.
        await this.spacing.set(BigInt(this.count * 3), BigInt(before) * 4n + (beforeAuto === undefined ? 0n : beforeAuto ? 1n : 2n));
        await this.spacing.set(BigInt(this.count * 3 + 1), BigInt(after) * 4n + (afterAuto === undefined ? 0n : afterAuto ? 1n : 2n));
        if (!pageBreak) await this.spacing.set(BigInt(this.count * 3 + 2), BigInt(paragraphStyle ?? selectedStyle) * 2n + BigInt(contextualSpacing));
      }
      if (bookmarkPoints.count > firstBookmarkPoint) {
        await this.bookmarkRecords.attach(this.count, await bookmarkPoints.finish(firstBookmarkPoint), 0);
        firstBookmarkPoint = bookmarkPoints.count;
      }
      if (!inRow) await this.sectionGeometry.set(BigInt(this.count), BigInt(sectionBlock));
      const row = BigInt((inRow ? this.cellCount++ : this.count++) * 6);
      await target.set(row, BigInt(start)); await target.set(row + 1n, BigInt(end));
      await target.set(row + 2n, BigInt(firstRun)); await target.set(row + 3n, BigInt(this.runCount));
      await target.set(row + 4n, pageBreak === "column" ? 4n : pageBreak === "before" ? 3n : pageBreak ? 1n : pageBreakBefore && !inRow ? 5n : 0n);
      await target.set(row + 5n, (alignment === "distribute" ? 5n : alignment === "left" ? 4n : alignment === "both" ? 3n : alignment === "right" ? 2n : alignment === "center" ? 1n : 0n) | (direction === "rtl" ? 8n : 0n) | (BigInt(textAlignment === undefined ? 0 : docxTextAlignments.indexOf(textAlignment) + 1) << 4n));
      labelOffset = 0;
      firstRun = this.runCount; start = undefined;
      paragraphTabHead = undefined; paragraphStyle = undefined;
    };
    const comments = new RetainedRtfComments(storage, signal, this.commentRecords);
    const references = pdf ? new RetainedRtfReferences(storage, signal) : undefined;
    const steps = rtfTextSteps(size, pdf, docx ? "docx" : undefined, txt, html);
    let next = steps.next();
    while (!next.done || endnoteCursor < endnoteCount) {
      signal.throwIfAborted();
      if (next.done) {
        if (!endnotesStarted) { await paragraph(); await paragraph(true); endnotesStarted = true; }
        const row = BigInt(endnoteCursor++ * 2);
        const position = Number(await endnoteText.get(row)), size = Number(await endnoteText.get(row + 1n));
        next = {done: false, value: JSON.parse(new TextDecoder().decode(await storage.read(position, size)))};
      }
      if (++work % 16384 === 0) await yieldTurn(signal);
      const step = next.value;
      if (step.kind === "track-revisions") {trackRevisions = true; next = steps.next();}
      else if (step.kind === "revision-author") {
        const bytes = encoder.encode(step.value);
        await authorSpans.add({position: await storage.append(bytes), size: bytes.length});
        if (step.end) {
          const author = await authorSpans.finish(firstAuthorSpan); firstAuthorSpan = authorSpans.count;
          await revisionAuthors.set(BigInt(step.index * 2), BigInt(author.position));
          await revisionAuthors.set(BigInt(step.index * 2 + 1), BigInt(author.size));
        }
        next = steps.next();
      } else if (step.kind === "page-reference") {
        this.hasPageReferences = true;
        this.referencePages ??= new SpanMap(storage, signal);
        const bytes = encoder.encode(step.target), key = {position: await storage.append(bytes), size: bytes.length};
        next = steps.next((await this.referencePages.get(key))?.position ?? (referencePages ? 0 : undefined));
      } else if (step.kind === "reference-scan") {
        if (step.step.kind === "read") {
          const at = step.step.position, page = Math.floor(at / 4096);
          if (at >= size) {next = steps.next(); continue;}
          if (page !== sourcePage) {sourcePage = page; sourceBytes = new Uint8Array(await storage.read(position + page * 4096, Math.min(4096, size - page * 4096)));}
          next = steps.next(sourceBytes[at % 4096]);
        } else next = steps.next(await references!.scan(step.step));
      } else if (step.kind === "reference-source") {await references!.scan(step); next = steps.next();}
      else if (step.kind === "reference-ready") {await references!.finish(); next = steps.next();}
      else if (step.kind === "reference-length") next = steps.next(await references!.select(step.name));
      else if (step.kind === "reference-character") next = steps.next(await references!.character(step.index));
      else if (step.kind === "bookmark-text") {
        const bytes = encoder.encode(step.value);
        await bookmarkNames.add({position: await storage.append(bytes), size: bytes.length});
        next = steps.next();
      } else if (step.kind === "bookmark-end") {
        if (inRow) throw new Error("Unsupported RTF bookmark in a table");
        const name = await bookmarkNames.finish(firstBookmarkName); firstBookmarkName = bookmarkNames.count;
        if (name.size) {
          start ??= length; end = length;
          const bytes = new Uint8Array(32), view = new DataView(bytes.buffer);
          [length - start, name.position, name.size, step.start ? 1 : 2].forEach((value, index) => view.setFloat64(index * 8, value));
          await bookmarkPoints.add({position: await storage.append(bytes), size: bytes.length});
        }
        next = steps.next();
      } else if (step.kind === "comment-destination" || step.kind === "comment-text" || step.kind === "comment-date" || step.kind === "comment-paragraph") {
        start ??= length; end = length;
        await comments.step(step, this.count, length - start); next = steps.next();
      } else if (step.kind === "read") {
        if (step.position >= size) { next = steps.next(undefined); continue; }
        const selected = Math.floor(step.position / 4096);
        if (selected !== sourcePage) {
          sourceBytes = new Uint8Array(await storage.read(position + selected * 4096, Math.min(4096, size - selected * 4096)));
          sourcePage = selected;
        }
        next = steps.next(sourceBytes[step.position % 4096]);
      } else if (step.kind === "footnote-start" || step.kind === "footnote-text" || step.kind === "footnote-paragraph" || step.kind === "footnote-end") {
        if (pdf) {
          if (step.kind === "footnote-start") {
            if (inRow) throw new Error("Unsupported RTF footnote in a table");
            if (step.noteKind === "endnote") pdfEndnote = new RtfPdfEndnote(step.label!, step.anchor!);
            else pdfNote = new RtfPdfFootnote(step.label!, pageWidth - margins.left - margins.right,
              pageHeight - margins.top - margins.bottom - footnoteHeight(paragraphNotes));
            await finishRun();
            runFont = Number(await fonts.get(BigInt(step.anchor?.font ?? 0)) ?? 2n);
            runBold = step.anchor?.bold ?? false; runItalic = step.anchor?.italic ?? false;
            const marker = rtfSuperscript(step.anchor?.size ?? 12, runBold, runItalic, docxFontFamilies[runFont]!);
            runSize = marker.size; runRise = marker.baselineRise;
            start ??= length;
            for (const byte of encoder.encode(step.label!)) { buffer[used++] = byte; length++; if (used === buffer.length) await flush(); }
            end = length; await finishRun();
          } else if (pdfEndnote) {
            const bytes = encoder.encode(JSON.stringify(pdfEndnote.text(step))), row = BigInt(endnoteCount++ * 2);
            await endnoteText.set(row, BigInt(await storage.append(bytes))); await endnoteText.set(row + 1n, BigInt(bytes.length));
            if (step.kind === "footnote-end") pdfEndnote = undefined;
          } else if (step.kind === "footnote-text") pdfNote!.add(step, docxFontFamilies[Number(await fonts.get(BigInt(step.style?.font ?? 0)) ?? 2n)]!);
          else if (step.kind === "footnote-paragraph") pdfNote!.endParagraph();
          else { paragraphNotes.push(...pdfNote!.finish()); pdfNote = undefined; }
          next = steps.next(); continue;
        }
        if (step.kind === "footnote-start") {
          await finishRun();
          // The low bit distinguishes endnotes in the unsigned reference table.
          noteKind = step.noteKind;
          await this.noteReferences.set(BigInt(this.runCount), BigInt(step.id * 2 + (noteKind === "endnote" ? 1 : 0)));
          start ??= length;
          for (const byte of encoder.encode("\ufffc")) { buffer[used++] = byte; length++; if (used === buffer.length) await flush(); }
          end = length;
          await finishRun();
        }
        const spans = noteSpans[noteKind];
        const bytes = encoder.encode(html ? rtfHtmlNote(step) : (spans.count ? "" : docxNotesPrefix(noteKind)) + rtfDocxNote(step, noteKind));
        await spans.add({position: await storage.append(bytes), size: bytes.length});
        next = steps.next();
      } else if (step.kind === "dropdown-text") {
        const bytes = encoder.encode(step.value);
        await entrySpans.add({position: await storage.append(bytes), size: bytes.length}); next = steps.next();
      } else if (step.kind === "dropdown-entry-end") {
        const entry = await entrySpans.finish(firstEntrySpan);
        await entries.set(BigInt(entryCount * 2), BigInt(entry.position));
        await entries.set(BigInt(entryCount++ * 2 + 1), BigInt(entry.size));
        firstEntrySpan = entrySpans.count; next = steps.next();
      } else if (step.kind === "dropdown-end") {
        if (step.valid) {
          const first = entrySpans.count;
          for (let entry = 0; !pdf && entry < entryCount; entry++) {
            signal.throwIfAborted();
            const position = Number(await entries.get(BigInt(entry * 2))), size = Number(await entries.get(BigInt(entry * 2 + 1)));
            const decoder = new TextDecoder();
            const prefix = encoder.encode('<w:listEntry w:val="');
            await entrySpans.add({position: await storage.append(prefix), size: prefix.length});
            for (let offset = 0; offset < size; offset += 1024) {
              signal.throwIfAborted();
              const value = decoder.decode(await storage.read(position + offset, Math.min(1024, size - offset)), {stream: offset + 1024 < size})
                .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
                .replaceAll("\t", "&#9;").replaceAll("\n", "&#10;").replaceAll("\r", "&#13;");
              const bytes = encoder.encode(value);
              await entrySpans.add({position: await storage.append(bytes), size: bytes.length});
            }
            const suffix = encoder.encode('"/>');
            await entrySpans.add({position: await storage.append(suffix), size: suffix.length});
          }
          const choices = await entrySpans.finish(first), id = ++this.dropdownCount, row = BigInt(id * 5);
          await this.dropdowns.set(row, BigInt(step.selection));
          await this.dropdowns.set(row + 1n, BigInt(choices.position)); await this.dropdowns.set(row + 2n, BigInt(choices.size));
          await this.dropdowns.set(row + 3n, (await entries.get(BigInt(step.selection * 2)))!);
          await this.dropdowns.set(row + 4n, (await entries.get(BigInt(step.selection * 2 + 1)))!);
          await dropdownIds.set(BigInt(step.index), BigInt(id));
        }
        firstEntrySpan = entrySpans.count; entryCount = 0; next = steps.next();
      } else if (step.kind === "sequence") {
        const bytes = encoder.encode(step.name), position = storage.allocate(bytes.length);
        await storage.write(position, bytes);
        const key = {position, size: bytes.length}, previous = await sequenceCounters.get(key);
        const bytesRead = previous ? await storage.read(previous.position, 8) : undefined;
        const value = step.restart ?? (bytesRead ? new DataView(bytesRead.buffer, bytesRead.byteOffset, 8).getFloat64(0) : 0) + (step.repeat ? 0 : 1);
        const counter = new Uint8Array(8), at = previous?.position ?? storage.allocate(8);
        new DataView(counter.buffer).setFloat64(0, value);
        await storage.write(at, counter);
        if (!previous) await sequenceCounters.set(key, {position: at, size: 8});
        next = steps.next(value);
      } else if (step.kind === "document-field") {
        const bytes = encoder.encode(JSON.stringify(step.field)), id = ++this.fieldCount;
        await this.documentFields.set(BigInt(id * 2), BigInt(await storage.append(bytes)));
        await this.documentFields.set(BigInt(id * 2 + 1), BigInt(bytes.length));
        await fieldIds.set(BigInt(step.field.id), BigInt(id)); next = steps.next();
      } else if (step.kind === "uri-text") {
        const bytes = encoder.encode(step.value);
        await uriSpans.add({position: await storage.append(bytes), size: bytes.length}); next = steps.next();
      } else if (step.kind === "uri-end") {
        if (step.valid) {
          const uri = await uriSpans.finish(firstUriSpan);
          // Stored URI IDs survive retain() calls; field IDs are local to this input.
          const id = ++this.uriCount;
          await this.uris.set(BigInt(id * 2), BigInt(uri.position));
          await this.uris.set(BigInt(id * 2 + 1), BigInt(uri.size));
          await links.set(BigInt(step.index), BigInt(id));
        }
        firstUriSpan = uriSpans.count; next = steps.next();
      } else if (step.kind === "list-read") {
        const value = await listState.get(BigInt(step.index));
        next = steps.next(value === undefined ? undefined : Number(value));
      } else if (step.kind === "list-write") {await listState.set(BigInt(step.index), BigInt(step.value)); next = steps.next();
      } else if (step.kind === "group-read") next = steps.next(Number(await groups.get(BigInt(step.index)) ?? 0n));
      else if (step.kind === "group-write") { await groups.set(BigInt(step.index), BigInt(step.value)); next = steps.next(); }
      else if (step.kind === "page-number-start") { pageNumberStart = step.value; next = steps.next(); }
      else if (step.kind === "html-auto-spacing") { this.addParaTableSpacing = false; next = steps.next(); }
      else if (step.kind === "default-tab-stop") {
        if (pdf) this.defaultTabStop = step.value > 0 ? step.value : 709 / 20;
        next = steps.next();
      }
      else if (step.kind === "tab-group") {
        if (pdf || docx) {
          if (step.active) {
            await tabGroups.set(BigInt(tabDepth * 3), BigInt(tabHead));
            await tabGroups.set(BigInt(tabDepth * 3 + 2), BigInt(selectedStyle));
            await tabGroups.set(BigInt(tabDepth++ * 3 + 1), BigInt(tabAlignment * 8 + tabLeader));
          } else {
            tabHead = Number(await tabGroups.get(BigInt(--tabDepth * 3)) ?? 0n);
            const flags = Number(await tabGroups.get(BigInt(tabDepth * 3 + 1)) ?? 0n);
            tabAlignment = Math.floor(flags / 8); tabLeader = flags % 8;
            selectedStyle = Number(await tabGroups.get(BigInt(tabDepth * 3 + 2)) ?? 0n);
          }
        }
        next = steps.next();
      }
      else if (step.kind === "tab-control") {
        if ((pdf || docx) && !story && !inRow) {
          if (step.control === "pard") {selectedStyle = 0; tabHead = 0; tabAlignment = 0; tabLeader = 0;}
          else if (step.control === "tldot") tabLeader = 1;
          else if (step.control === "tlul" || step.control === "tlth") tabLeader = 2;
          else if (step.control === "tlhyph") tabLeader = 3;
          else if (step.control === "tlmdot") tabLeader = 4;
          else if (step.control === "tx") {
            const row = BigInt(++this.tabCount * 3), value = step.value!;
            await this.tabDefinitions.set(row, BigInt(tabHead));
            await this.tabDefinitions.set(row + 1n, BigInt(Math.abs(value) * 2 + (value < 0 ? 1 : 0)));
            await this.tabDefinitions.set(row + 2n, BigInt(tabAlignment * 8 + tabLeader));
            tabHead = this.tabCount; tabAlignment = 0; tabLeader = 0;
          } else if (step.control !== "intbl") tabAlignment = step.control === "tqr" ? 1 : step.control === "tqc" ? 2 : 3;
        }
        next = steps.next();
      }
      else if (step.kind === "tab-content") {
        if ((pdf || docx) && !story && !inRow) {paragraphTabHead ??= tabHead; paragraphStyle ??= selectedStyle;}
        next = steps.next();
      }
      else if (step.kind === "style-definition") {
        if (pdf || docx) {
          const key = BigInt(step.index) * 4n + (step.family === "character" ? 2n : 0n);
          await styleProperties.set(key, step.basedOn === undefined ? 0n : BigInt(step.basedOn) + 1n);
          await styleProperties.set(key + 1n, step.bold === undefined ? 0n : step.bold ? 2n : 1n);
        }
        if (docx) {
          const fontPosition = step.font === undefined ? 0 : Number(await fontNames.get(BigInt(step.font * 2)) ?? 0n);
          const fontSize = step.font === undefined ? 0 : Number(await fontNames.get(BigInt(step.font * 2 + 1)) ?? 0n);
          const style: RtfStyle = {...step,
            sourceFontFamily: fontSize ? new TextDecoder().decode(await storage.read(fontPosition, fontSize)) : undefined,
            textColor: step.color === undefined ? undefined : step.color === 0 ? "auto" : Number(await colors.get(BigInt(step.color)) ?? 0n).toString(16).padStart(6, "0")};
          const bytes = encoder.encode(JSON.stringify(style)), key = BigInt(step.index) * 4n + (step.family === "character" ? 2n : 0n);
          await styleDefinitions.set(key, BigInt(await storage.append(bytes)));
          await styleDefinitions.set(key + 1n, BigInt(bytes.length));
          const xml = encoder.encode((styleSpans.count ? "" : rtfDocxStylesPrefix) + rtfDocxStyle(style));
          await styleSpans.add({position: await storage.append(xml), size: xml.length});
        }
        next = steps.next();
      }
      else if (step.kind === "style-read") {
        const value = await styleProperties.get(BigInt(step.index) * 4n + (step.family === "character" ? 2n : 0n) + (step.property === "bold" ? 1n : 0n));
        next = steps.next(value ? Number(value - 1n) : undefined);
      }
      else if (step.kind === "paragraph-style-select") {if (!story) selectedStyle = step.index; next = steps.next();}
      else if (step.kind === "section-end") {
        await paragraph(); await saveSection();
        sectionBlock = this.count;
        sectionParity = 0n;
        next = steps.next();
      }
      else if (step.kind === "section-start") {
        tableBlock = undefined;
        sectionParity = step.type === "oddPage" ? 1n : step.type === "evenPage" ? 2n : 0n;
        if (this.count > firstBlock) await paragraph("before");
        next = steps.next();
      }
      else if (step.kind === "margin") { margins[step.side] = step.value; next = steps.next(); }
      else if (step.kind === "page-size") {
        pageWidth = step.value.width; pageHeight = step.value.height;
        sectionNumberFormat = step.value.pageNumberFormat;
        pageOrientation = step.value.orientation === "landscape" ? 1n : 0n;
        sectionColumns = step.value.columnCount;
        sectionSeparator = step.value.columnSeparator;
        sectionGap = step.value.columnGap; sectionGaps = step.value.columnGaps; sectionWidths = step.value.columnWidths;
        next = steps.next();
      }
      else if (step.kind === "color-read") {
        const color = await colors.get(BigInt(step.index));
        next = steps.next(color === undefined ? undefined : Number(color));
      }
      else if (step.kind === "color-write") { await colors.set(BigInt(step.index), BigInt(step.value)); next = steps.next(); }
      else if (step.kind === "font-exists") {next = steps.next(Number(await fonts.get(BigInt(step.index)) !== undefined)); continue;}
      else if (step.kind === "font-write") {
        await fonts.set(BigInt(step.index), BigInt(step.value));
        const bytes = encoder.encode(step.name), position = storage.allocate(bytes.length);
        await storage.write(position, bytes);
        await fontNames.set(BigInt(step.index * 2), BigInt(position));
        await fontNames.set(BigInt(step.index * 2 + 1), BigInt(bytes.length));
        next = steps.next();
      }
      else if (step.kind === "header" || step.kind === "footer") {
        if (step.active) { story = new DocxStoryContent(612 - margins.left - margins.right, 792); storyKind = step.kind; storyAlignment = "left"; storyLineSpacing = undefined; storyFirstLine = true; footerLineDescent = 0;
          if (storyKind === "header") delete stories.headerAscent; else delete stories.footerDescent; }
        else if (story) { story.finish(); stories[storyKind] = story.parts; story = undefined; }
        next = steps.next();
      }
      else if (story && step.kind === "text") {
        const alignment = step.alignment === "both" || step.alignment === "distribute" ? "left" : step.alignment ?? "left";
        if (storyAlignment !== alignment || storyLineSpacing?.line !== step.lineSpacing?.line || storyLineSpacing?.rule !== step.lineSpacing?.rule) {
          storyAlignment = alignment; storyLineSpacing = step.lineSpacing;
          story.align(storyAlignment, storyLineSpacing);
        }
        if (step.value === "\n") { story.endLine(); storyFirstLine = false; footerLineDescent = 0; }
        else {
          const fontFamily = step.font === -1 ? "Times-Roman" : docxFontFamilies[Number(await fonts.get(BigInt(step.font)) ?? 0n)]!;
          if (storyKind === "header" && storyFirstLine) stories.headerAscent = Math.max(stories.headerAscent ?? 0, docxParagraphAscent(step.size, step.bold, step.italic, fontFamily));
          if (storyKind === "footer") {
            footerLineDescent = Math.max(footerLineDescent, Math.round(docxFontDescent(step.size, step.bold, step.italic, fontFamily) * 20) / 20);
            stories.footerDescent = footerLineDescent;
          }
          const metrics = step.script ? (step.script === 1 ? rtfSuperscript : rtfSubscript)(step.size, step.bold, step.italic, fontFamily) : {size: step.size, baselineRise: step.baselineRise};
          const fontPosition = docx ? Number(await fontNames.get(BigInt(step.font * 2)) ?? 0n) : 0;
          const fontSize = docx ? Number(await fontNames.get(BigInt(step.font * 2 + 1)) ?? 0n) : 0;
          const sourceFontFamily = docx ? fontSize ? new TextDecoder().decode(await storage.read(fontPosition, fontSize)) : "Times New Roman" : undefined;
          const style = {...metrics, hidden: step.hidden, ...(step.caps === undefined ? {} : {caps: step.caps}), ...(step.outline === undefined ? {} : {outline: step.outline}), ...(sourceFontFamily ? {sourceFontFamily} : {}), spaceExpansion: pdf && step.expandedSpace && fontFamily !== "Courier" ? metrics.size / 6 : 0, autoKerning: step.autoKerning, ...(step.shadow === undefined ? {} : {shadow: step.shadow}), ...(step.smallCaps === undefined ? {} : {smallCaps: step.smallCaps}), bold: step.bold, italic: step.italic, underline: step.underline, strike: step.strike, ...(step.imprint === undefined ? {} : {imprint: step.imprint}), ...(step.imprint === false ? {emboss: false} : {}), fontFamily, color: step.color.toString(16).padStart(6, "0")};
          if (step.pageField) {
            story.simple(step.pageField, style);
            const part = story.parts.at(-1)!;
            if (pdf && "field" in part) {
              if (part.field === "NUMPAGES") part.numberFormat = "section";
              if (step.pageFieldFormat) part.pageFieldFormat = step.pageFieldFormat;
            }
          }
          else if (pdf && step.dropdown) {
            const dropdown = Number(await dropdownIds.get(BigInt(step.dropdown)) ?? 0n), row = BigInt(dropdown * 5);
            const position = Number(await this.dropdowns.get(row + 3n)), size = Number(await this.dropdowns.get(row + 4n));
            const decoder = new TextDecoder();
            for (let offset = 0; offset < size; offset += 4096) {
              signal.throwIfAborted();
              story.add(decoder.decode(await storage.read(position + offset, Math.min(4096, size - offset)), {stream: offset + 4096 < size}), style);
            }
          } else story.add(!pdf && step.expandedSpace && fontFamily !== "Courier" ? "\u2006 " : step.value, style);
        }
        next = steps.next();
      }
      else if (step.kind === "row-start") {
        await paragraph();
        inRow = true; rowFirst = this.cellCount; columnCount = 0; edge = 0;
        if (tableBlock === undefined) {
          tableBlock = this.count++;
          await this.sectionGeometry.set(BigInt(tableBlock), BigInt(sectionBlock));
          await blocks.set(BigInt(tableBlock * 6), BigInt(rowFirst));
          await blocks.set(BigInt(tableBlock * 6 + 4), 2n);
        }
        next = steps.next();
      }
      else if (step.kind === "cell-edge") {
        if (inRow) {
          if (step.value <= edge) throw new Error("Invalid RTF cell width");
          await this.cellWidths.set(BigInt(rowFirst + columnCount++), BigInt(step.value - edge)); edge = step.value;
        }
        next = steps.next();
      }
      else if (step.kind === "cell-end") {
        if (inRow) { start ??= length; end = length; await paragraph(); }
        next = steps.next();
      }
      else if (step.kind === "row-end") {
        if (inRow && tableBlock !== undefined) {
          if (!columnCount || this.cellCount - rowFirst !== columnCount) throw new Error("Invalid RTF table row");
          const at = BigInt(tableBlock * 6), previous = await blocks.get(at + 2n);
          if (previous !== undefined && Number(previous) !== columnCount) throw new Error("Unsupported RTF changing table grid");
          await blocks.set(at + 1n, BigInt(this.cellCount)); await blocks.set(at + 2n, BigInt(columnCount));
          inRow = false;
        }
        next = steps.next();
      }
      else if (step.kind === "page-break" || step.kind === "column-break") {
        const currentTabs = paragraphTabHead ?? tabHead;
        tableBlock = undefined; await paragraph(); await paragraph(step.kind === "column-break" ? "column" : true);
        paragraphTabHead = currentTabs; next = steps.next();
      }
      else if (step.kind === "picture") {
        const inline = pdf || html || docx && !story && step.format === "png";
        if (inline) await finishRun(); else await paragraph();
        if (step.position < 0 || !step.length) throw new Error("Empty RTF picture");
        const imagePosition = storage.allocate(step.binary ? step.length : Math.floor(step.length / 2));
        let imageSize = 0, nibble = -1;
        for (let offset = 0; offset < step.length; offset += 4096) {
          await yieldTurn(signal);
          const bytes = await storage.read(position + step.position + offset, Math.min(4096, step.length - offset));
          if (step.binary) { await storage.write(imagePosition + imageSize, bytes); imageSize += bytes.length; continue; }
          const decoded = rtfPictureHex(bytes, nibble); nibble = decoded.nibble;
          await storage.write(imagePosition + imageSize, decoded.bytes); imageSize += decoded.bytes.length;
        }
        if (nibble >= 0 || imageSize < 24) throw new Error("Truncated RTF picture");
        let pixels: {width: number; height: number};
        if (step.format === "jpeg") {
          pixels = await readJpegMetadataFromSource({size: imageSize, read: (offset, length) => storage.read(imagePosition + offset, length)}, signal);
        } else {
          const header = await storage.read(imagePosition, 24);
          if (![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => header[index] === byte)) throw new Error("Invalid RTF PNG signature");
          const dimensions = new DataView(header.buffer, header.byteOffset, header.byteLength);
          pixels = {width: dimensions.getUint32(16), height: dimensions.getUint32(20)};
        }
        const {width, height, crop} = rtfPictureSize(pixels, step.width, step.height, step.scaleX, step.scaleY, step.crop);
        const images = inline ? this.inlineImages : this.images;
        const row = BigInt((inline ? this.runCount : this.count) * 5);
        await images.set(row, BigInt(imagePosition)); await images.set(row + 1n, BigInt(imageSize));
        await images.set(row + 2n, BigInt(Math.round(width * 20))); await images.set(row + 3n, BigInt(Math.round(height * 20)));
        const cropBytes = new Uint8Array(32), cropView = new DataView(cropBytes.buffer);
        crop.forEach((value, index) => cropView.setFloat64(index * 8, value));
        const cropPosition = storage.allocate(cropBytes.length);
        await storage.write(cropPosition, cropBytes);
        await images.set(row + 4n, BigInt(cropPosition));
        if (inline) {
          start ??= length;
          for (const byte of encoder.encode("\ufffc")) { buffer[used++] = byte; length++; if (used === buffer.length) await flush(); }
          end = length;
          await finishRun();
        } else { start = end = length; await paragraph(); }
        next = steps.next();
      }
      else if (step.kind === "text") {
        list = step.list; outlineLevel = step.outlineLevel;
        if ((pdf || docx) && !inRow) {paragraphTabHead ??= tabHead; paragraphStyle ??= selectedStyle;}
        paragraphBorders = step.paragraphBorders ?? 0;
        paragraphBorderWidths = step.paragraphBorderWidths ?? [];
        paragraphBorderSpaces = step.paragraphBorderSpaces ?? [];
        paragraphBorderColors = step.paragraphBorderColors ?? [];
        paragraphFill = step.paragraphFill ?? 0;
        pageBreakBefore = step.pageBreakBefore; lineSpacing = step.lineSpacing; keepLines = step.keepLines; keepNext = step.keepNext; widowControl = step.widowControl; textAlignment = step.textAlignment;
        direction = step.direction; alignment = step.alignment; before = step.before; beforeAuto = step.beforeAuto; after = step.after; afterAuto = step.afterAuto; contextualSpacing = step.contextualSpacing ?? false; leftIndent = step.leftIndent; firstLineIndent = step.firstLineIndent; rightIndent = step.rightIndent;
        if (!inRow) tableBlock = undefined;
        const emptyParagraph = (pdf || docx) && !inRow && start === undefined && step.paragraphEnd;
        if (step.value === "\n" && !inRow && !emptyParagraph && (!(pdf || html || docx) || step.paragraphEnd)) {
          if (txt && step.paragraphEnd && start === undefined) start = end = length;
          await paragraph(false, step.paragraphMarkHidden);
        }
        else {
          const citation = step.uri ? Number(await fieldIds.get(BigInt(step.uri)) ?? 0n) : 0;
          const whitespace = step.value.trim().length === 0;
          if (txt || citation || step.sequenceField || step.formField || start !== undefined || !whitespace || (pdf || html || docx && !inRow) && step.value === "\n" || (pdf || docx) && !inRow && step.value === "\t" || docx && !inRow && step.value === " " || pdf && !inRow && step.value === " ") {
            start ??= length;
            const dropdown = step.dropdown ? Number(await dropdownIds.get(BigInt(step.dropdown)) ?? 0n) : 0;
            const uri = step.uri ? Number(await links.get(BigInt(step.uri)) ?? 0n) : 0;
            // Unauthored PDF body fonts use the bundled Times New Roman / Liberation Serif face.
            const font = Number(await fonts.get(BigInt(step.font)) ?? (pdf ? 7n : 0n));
            const fontPosition = Number(await fontNames.get(BigInt(step.font * 2)) ?? 0n), fontSize = Number(await fontNames.get(BigInt(step.font * 2 + 1)) ?? 0n);
            const fontPositionCs = step.fontCs < 0 ? 0 : Number(await fontNames.get(BigInt(step.fontCs * 2)) ?? 0n);
            const fontSizeCs = step.fontCs < 0 ? 0 : Number(await fontNames.get(BigInt(step.fontCs * 2 + 1)) ?? 0n);
            const script = docx && !inRow ? step.script : 0;
            const {size, baselineRise} = step.script && !script ? (step.script === 1 ? rtfSuperscript : rtfSubscript)(step.size, step.bold, step.italic, docxFontFamilies[font]!) : {size: step.size, baselineRise: step.baselineRise};
            const color = docx && step.autoColor ? 0x1000000 : step.color;
            if (pdf && step.listLabel && list?.levels[list.level]?.alignment)
              labelOffset = Math.round(docxRunWidth(step.value.endsWith("\t") ? step.value.slice(0, -1) : step.value, size, step.bold, step.italic, docxFontFamilies[font], step.autoKerning) * (list.levels[list.level]!.alignment === 1 ? 10 : 20));
            const expandedSpace = pdf && !!step.expandedSpace && docxFontFamilies[font] !== "Courier";
            // Multiples of three retain text fields; offsets one/two retain unchecked/checked fields.
            const formField = step.formField ? step.formField.id * 3 + (step.formField.name === "form-checkbox" ? step.formField.checked ? 2 : 1 : 0) : 0;
            const highlight = step.highlight || (pdf && step.shading > 1 ? step.shading - 1 : 0);
            if (runCharacterStyle !== step.characterStyle || runCharacterBoldReset !== step.characterBoldReset || runBoldReset !== step.boldReset || runShading !== step.shading || runBorder !== step.border || runRevision?.id !== step.trackedChange?.id || runReference?.id !== step.pageReference?.id || runSizeCs !== step.sizeCs || runFontPositionCs !== fontPositionCs || runFontSizeCs !== fontSizeCs || runHorizontalScale !== step.horizontalScale || runCharacterSpacing !== step.characterSpacing || runShadow !== step.shadow || runLanguageCsId !== step.languageCsId || runSequence?.id !== step.sequenceField?.id || runLanguageAsian !== step.languageAsianId || runLanguage !== step.languageId || runPosition !== (step.position ?? 0) || runHidden !== step.hidden || runOutline !== step.outline || runSmallCaps !== step.smallCaps || runRuby?.id !== step.ruby?.id || runRuby?.annotation !== step.ruby?.annotation || runDropdown !== (pdf ? 0 : dropdown) || runFormField !== formField || runScript !== script || runDocumentField !== citation || runFontPosition !== fontPosition || runFontSize !== fontSize || runExpandedSpace !== expandedSpace || runCaps !== step.caps || runAutoKerning !== step.autoKerning || runUri !== uri || step.pageField || runField !== step.pageField || runRise !== baselineRise || runFont !== font || runSize !== size || runItalicCs !== step.italicCs || runBoldCs !== step.boldCs || runBold !== step.bold || runItalic !== step.italic || runImprint !== step.imprint || runStrike !== step.strike || runUnderline !== step.underline || runColor !== color || runHighlight !== highlight) {
              await finishRun(); runCharacterStyle = step.characterStyle; runCharacterBoldReset = step.characterBoldReset; runBoldReset = step.boldReset; runSizeCs = step.sizeCs; runFontPositionCs = fontPositionCs; runFontSizeCs = fontSizeCs; runHorizontalScale = step.horizontalScale; runCharacterSpacing = step.characterSpacing; runShadow = step.shadow; runLanguageCsId = step.languageCsId; runBorder = step.border; runRevision = step.trackedChange; runReference = step.pageReference; runSequence = step.sequenceField; runLanguageAsian = step.languageAsianId; runLanguage = step.languageId; runPosition = step.position ?? 0; runHidden = step.hidden; runOutline = step.outline; runCaps = step.caps; runSmallCaps = step.smallCaps; runRuby = step.ruby; runDropdown = pdf ? 0 : dropdown; runFormField = formField; runScript = script; runDocumentField = citation; runFontPosition = fontPosition; runFontSize = fontSize; runExpandedSpace = expandedSpace; runAutoKerning = step.autoKerning; runUri = uri; runField = step.pageField; runFieldFormat = step.pageFieldFormat; runSize = size; runRise = baselineRise; runItalicCs = step.italicCs; runBoldCs = step.boldCs; runBold = step.bold; runItalic = step.italic; runImprint = step.imprint; runStrike = step.strike; runUnderline = step.underline; runFont = font; runColor = color; runHighlight = highlight; runShading = step.shading;
            }
            if (pdf && dropdown) {
              const row = BigInt(dropdown * 5);
              const position = Number(await this.dropdowns.get(row + 3n)), size = Number(await this.dropdowns.get(row + 4n));
              for (let offset = 0; offset < size; offset += 4096) {
                signal.throwIfAborted();
                const bytes = await storage.read(position + offset, Math.min(4096, size - offset));
                for (const byte of bytes) { buffer[used++] = byte; length++; if (used === buffer.length) await flush(); }
              }
            } else {
              const bytes = encoder.encode(emptyParagraph ? "" : !pdf && !citation && step.expandedSpace && docxFontFamilies[font] !== "Courier" ? "\u2006 " : pdf && step.caps ? docxDisplayUppercase(step.value) : step.value);
              for (const byte of bytes) { buffer[used++] = byte; length++; if (used === buffer.length) await flush(); }
            }
            // A zero-length run retains the paragraph mark or empty editable result.
            if (emptyParagraph || (citation || step.sequenceField || step.formField) && !step.value) await finishRun(true);
            if (txt || step.sequenceField || step.formField || !whitespace || (pdf || docx && !inRow) && step.value === "\n" || (pdf || docx) && !inRow && step.value === "\t" || docx && !inRow && step.value === " ") end = length;
            if (emptyParagraph) await paragraph(false, step.paragraphMarkHidden);
          }
        }
        next = steps.next();
      }
    }
    await paragraph(); await flush();
    // Empty documents still own a block so their paper metadata stays isolated.
    if (this.count === firstBlock) { start = 0; await paragraph(); }
    for (const kind of ["footnote", "endnote"] as const) if (noteSpans[kind].count) {
      if (!html) {
        const suffix = encoder.encode(`</w:${kind}s>`);
        await noteSpans[kind].add({position: await storage.append(suffix), size: suffix.length});
      }
      const part = await noteSpans[kind].finish();
      const at = BigInt(firstBlock * 4 + (kind === "endnote" ? 2 : 0));
      await this.noteParts.set(at, BigInt(part.position));
      await this.noteParts.set(at + 1n, BigInt(part.size));
    }
    await saveSection();
    const storyBytes = encoder.encode(JSON.stringify(stories)), storyPosition = storage.allocate(storyBytes.length);
    await storage.write(storyPosition, storyBytes);
    await this.storySections.set(BigInt(firstBlock * 2), BigInt(storyPosition));
    await this.storySections.set(BigInt(firstBlock * 2 + 1), BigInt(storyBytes.length));
    if (pageNumberStart !== undefined) await this.margins.set(BigInt(firstBlock * 7 + 6), BigInt(pageNumberStart));
    await comments.finish();
    let namedStyles;
    if (styleSpans.count) {
      const suffix = encoder.encode("</w:styles>");
      await styleSpans.add({position: await storage.append(suffix), size: suffix.length});
      namedStyles = await styleSpans.finish();
    }
    return {firstPage, firstBlock, count: this.count - firstBlock, trackRevisions, ...(namedStyles ? {namedStyles} : {})};
  }
  async paragraphStyle(snapshot: RetainedTextSnapshot, index: number): Promise<RtfStyle | undefined> {
    const key = BigInt((snapshot.firstBlock + index) * 2), size = Number(await this.namedParagraphs.get(key + 1n) ?? 0n);
    if (!size) return;
    return JSON.parse(new TextDecoder().decode(await this.storage.read(Number(await this.namedParagraphs.get(key)), size)));
  }
  async tabStops(snapshot: RetainedTextSnapshot, index: number): Promise<DocxTabStop[]> {
    let head = Number(await this.paragraphTabs.get(BigInt(snapshot.firstBlock + index)) ?? 0n);
    const stops = new Map<number, DocxTabStop>();
    while (head) {
      this.signal.throwIfAborted();
      const row = BigInt(head * 3), encoded = Number(await this.tabDefinitions.get(row + 1n));
      const position = Math.floor(encoded / 2) * (encoded % 2 ? -1 : 1) / 20;
      if (!stops.has(position)) {
        if (stops.size >= 64) throw new Error("Unsupported RTF tab stops: more than 64 stops");
        const flags = Number(await this.tabDefinitions.get(row + 2n));
        stops.set(position, {position, alignment: docxTabAlignments[Math.floor(flags / 8)]!, ...(flags % 8 ? {leader: flags % 8 === 1 ? "dot" as const : flags % 8 === 2 ? "underscore" as const : flags % 8 === 3 ? "hyphen" as const : "middleDot" as const} : {})});
      }
      head = Number(await this.tabDefinitions.get(row) ?? 0n);
    }
    return [...stops.values()].sort((a, b) => a.position - b.position);
  }
  async list(snapshot: RetainedTextSnapshot, index: number): Promise<RtfList | undefined> {
    const row = BigInt((snapshot.firstBlock + index) * 5), id = await this.lists.get(row);
    if (id === undefined) return undefined;
    const position = Number(await this.lists.get(row + 3n)), size = Number(await this.lists.get(row + 4n));
    const decoder = new TextDecoder();
    let json = "";
    for (let offset = 0; offset < size; offset += 4096) {
      this.signal.throwIfAborted();
      json += decoder.decode(await this.storage.read(position + offset, Math.min(4096, size - offset)), {stream: true});
    }
    return {id: Number(id), level: Number(await this.lists.get(row + 1n)), number: Number(await this.lists.get(row + 2n)), levels: JSON.parse(json + decoder.decode())};
  }
  async sectionStories(index: number): Promise<DocxStories<never>> {
    const page = await this.sectionPageSize(index);
    index = Number(await this.pageSizes.get(BigInt(index * 11 + 4)) ?? BigInt(index));
    const size = Number(await this.storySections.get(BigInt(index * 2 + 1)));
    const position = Number(await this.storySections.get(BigInt(index * 2)));
    const stories = size ? JSON.parse(new TextDecoder().decode(await this.storage.read(position, size))) : this.stories;
    return {...stories, ...rtfColumns(page)};
  }
  async endnoteSeparator(snapshot: RetainedTextSnapshot, index: number): Promise<number | undefined> {
    return await this.endnoteBlocks.get(BigInt(snapshot.firstBlock + index)) ? 0 : undefined;
  }
  async footnotes(snapshot: RetainedTextSnapshot, index: number): Promise<FootnoteLine[]> {
    const key = (snapshot.firstBlock + index) * 2, size = Number(await this.pdfNotes.get(BigInt(key + 1)) ?? 0n);
    if (!size) return [];
    const position = Number(await this.pdfNotes.get(BigInt(key))), decoder = new TextDecoder();
    let json = "";
    for (let offset = 0; offset < size; offset += 4096) {
      this.signal.throwIfAborted();
      json += decoder.decode(await this.storage.read(position + offset, Math.min(4096, size - offset)), {stream: true});
    }
    return JSON.parse(json + decoder.decode());
  }
  async recordBookmarkPage(name: {position: number; size: number}, page: number): Promise<void> {
    if (!this.referencePages) return;
    if ((await this.referencePages.get(name))?.position !== page) {
      await this.referencePages.set(name, {position: page, size: 0});
      this.pageReferencesChanged = true;
    }
  }
  async *bookmarks(snapshot: RetainedTextSnapshot, index: number) {
    for await (const mark of this.bookmarkRecords.read(snapshot.firstBlock + index)) if (mark.kind !== "bookmark-end") yield mark;
  }
  bookmarkRanges(snapshot: RetainedTextSnapshot, index: number) {
    return this.bookmarkRecords.read(snapshot.firstBlock + index);
  }
  commentMarks(snapshot: RetainedTextSnapshot, index: number) {
    return this.commentRecords.marks(snapshot.firstBlock + index);
  }
  async *comments(snapshot: RetainedTextSnapshot, index: number): AsyncGenerator<RetainedComment> {
    for await (const comment of this.commentRecords.read(snapshot.firstBlock + index)) {
      if (!comment.date.size) {yield comment; continue;}
      const date = new TextDecoder().decode(await this.storage.read(comment.date.position, comment.date.size));
      const bytes = new TextEncoder().encode(`D:${date.replaceAll("-", "").replaceAll(":", "").replace("T", "")}`);
      yield {...comment, date: {position: await this.storage.append(bytes), size: bytes.length}};
    }
  }
  async notePart(snapshot: RetainedTextSnapshot, kind: "footnote" | "endnote") {
    const at = BigInt(snapshot.firstBlock * 4 + (kind === "endnote" ? 2 : 0));
    const size = Number(await this.noteParts.get(at + 1n) ?? 0n);
    return size ? {position: Number(await this.noteParts.get(at)), size} : undefined;
  }
  async pageSizeAt(snapshot: RetainedTextSnapshot, index = 0) {
    const section = Number(await this.sectionGeometry.get(BigInt(snapshot.firstBlock + index)) ?? BigInt(snapshot.firstBlock));
    const endnote = await this.endnoteBlocks.get(BigInt(snapshot.firstBlock + index));
    return this.sectionPageSize(section, !!endnote);
  }
  private async sectionPageSize(section: number, endnote = false) {
    const at = BigInt(section * 7);
    const size = BigInt(section * 11);
    const parity = await this.pageSizes.get(size + 3n);
    const columnGaps: number[] = [], columnWidths: number[] = [], count = Number(await this.pageSizes.get(size + 7n) ?? 0n);
    for (let index = 0; index < count; index++) {
      this.signal.throwIfAborted();
      columnGaps.push(Number(await this.columnGaps.get((BigInt(section) << 32n) + BigInt(index)) ?? 0n) / 20);
    }
    const widthCount = Number(await this.pageSizes.get(size + 8n) ?? 0n);
    for (let index = 0; index < widthCount; index++) {
      this.signal.throwIfAborted();
      columnWidths.push(Number(await this.columnWidths.get((BigInt(section) << 32n) + BigInt(index)) ?? 0n) / 20);
    }
    const margin = Math.round(2 * 72 / 2.54 * 20) / 20;
    return {width: Number(await this.pageSizes.get(size)) / 20, height: Number(await this.pageSizes.get(size + 1n)) / 20,
      sectionIndex: section, columnCount: Number(await this.pageSizes.get(size + 5n) ?? 1n), ...(parity ? {sectionType: parity === 1n ? "oddPage" as const : "evenPage" as const} : {}),
      columnGap: Number(await this.pageSizes.get(size + 6n) ?? 720n) / 20, columnGaps, columnWidths,
      columnSeparator: await this.pageSizes.get(size + 9n) === 1n,
      pageNumberFormat: docxPageNumberFormats[Number(await this.pageSizes.get(size + 10n) ?? 0n)]!,
      orientation: await this.pageSizes.get(size + 2n) ? "landscape" as const : "portrait" as const, margins: endnote ? {left: margin, right: margin, top: margin, bottom: margin, header: 0, footer: 0} : {
      left: Number(await this.margins.get(at)) / 20, right: Number(await this.margins.get(at + 1n)) / 20,
      top: Number(await this.margins.get(at + 2n)) / 20, bottom: Number(await this.margins.get(at + 3n)) / 20,
      header: Number(await this.margins.get(at + 4n)) / 20, footer: Number(await this.margins.get(at + 5n)) / 20
    }};
  }
  async pageNumberStartAt(snapshot: RetainedTextSnapshot, index: number): Promise<number | undefined> {
    const start = index === 0 ? await this.margins.get(BigInt(snapshot.firstBlock * 7 + 6)) : undefined;
    return start === undefined ? undefined : Number(start);
  }
  async pageBreak(snapshot: RetainedTextSnapshot, index: number): Promise<"always" | "before" | "column" | undefined> {
    const kind = await this.blocks.get(BigInt((snapshot.firstBlock + index) * 6 + 4));
    return kind === 1n ? "always" : kind === 3n ? "before" : kind === 4n ? "column" : undefined;
  }
  async pageBreakBefore(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.blocks.get(BigInt((snapshot.firstBlock + index) * 6 + 4)) === 5n;
  }
  async keepNext(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.keptNext.get(BigInt(snapshot.firstBlock + index)) === 1n;
  }
  async keepLines(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.keptLines.get(BigInt(snapshot.firstBlock + index)) === 1n;
  }
  async paragraphMarkHidden(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.hiddenMarks.get(BigInt(snapshot.firstBlock + index)) === 1n;
  }
  async paragraphBox(snapshot: RetainedTextSnapshot, index: number) {
    const block = snapshot.firstBlock + index, edges = Number(await this.paragraphBorders.get(BigInt(block))) || 0;
    if (!edges) return undefined;
    const widths = [], spaces = [], colors = [];
    for (let edge = 0; edge < 4; edge++) {
      widths.push(Number(await this.paragraphBorderWidths.get(BigInt(block * 4 + edge)) ?? 8n));
      spaces.push(Number(await this.paragraphBorderSpaces.get(BigInt(block * 4 + edge)) ?? 0n));
      colors.push(Number(await this.paragraphBorderColors.get(BigInt(block * 4 + edge)) ?? 0n));
    }
    return rtfParagraphBox(edges, widths, spaces, colors);
  }
  async paragraphFill(snapshot: RetainedTextSnapshot, index: number): Promise<string | undefined> {
    const value = Number(await this.paragraphFills.get(BigInt(snapshot.firstBlock + index)));
    return value ? (value - 1).toString(16).padStart(6, "0") : undefined;
  }
  async widowControl(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.widows.get(BigInt(snapshot.firstBlock + index)) === 1n;
  }
  async alignment(snapshot: RetainedTextSnapshot, index: number): Promise<"left" | "center" | "right" | "both" | "distribute" | undefined> {
    const alignment = (await this.blocks.get(BigInt((snapshot.firstBlock + index) * 6 + 5)) ?? 0n) & 7n;
    return alignment === 5n ? "distribute" : alignment === 4n ? "left" : alignment === 3n ? "both" : alignment === 2n ? "right" : alignment === 1n ? "center" : undefined;
  }
  async textAlignment(snapshot: RetainedTextSnapshot, index: number): Promise<DocxTextAlignment | undefined> {
    return docxTextAlignments[Number((await this.blocks.get(BigInt((snapshot.firstBlock + index) * 6 + 5)) ?? 0n) >> 4n) - 1];
  }
  async direction(snapshot: RetainedTextSnapshot, index: number): Promise<"ltr" | "rtl"> {
    return (await this.blocks.get(BigInt((snapshot.firstBlock + index) * 6 + 5)) ?? 0n) & 8n ? "rtl" : "ltr";
  }
  async indent(snapshot: RetainedTextSnapshot, index: number) {
    const at = BigInt((snapshot.firstBlock + index) * 3);
    const left = Number(await this.indents.get(at) ?? 0n), first = Number(await this.indents.get(at + 1n) ?? 0n);
    const right = Number(await this.indents.get(at + 2n) ?? 0n);
    return {right: Math.floor(right / 2) / 20 * (right % 2 ? -1 : 1), left: Math.floor(left / 2) / 20 * (left % 2 ? -1 : 1), firstLine: Math.floor(first / 2) / 20 * (first % 2 ? -1 : 1)};
  }
  async table(snapshot: RetainedTextSnapshot, index: number) {
    const at = BigInt((snapshot.firstBlock + index) * 6);
    if (await this.blocks.get(at + 4n) !== 2n) return undefined;
    const first = Number(await this.blocks.get(at)), last = Number(await this.blocks.get(at + 1n));
    const columns = Number(await this.blocks.get(at + 2n)), columnWidths: number[] = [];
    for (let column = 0; column < columns; column++) {
      this.signal.throwIfAborted();
      columnWidths.push(Number(await this.cellWidths.get(BigInt(first + column))) / 20);
    }
    return {rows: (last - first) / columns, columns, columnWidths, borders: {}, cellLineMetrics: "writer",
      cells: async () => columns,
      // RTF cells start at the authored grid with no default vertical border distance.
      vertical: async () => ({left: 0, right: 0, top: 0, bottom: 0}),
      styles: (row: number, cell: number) => this.blockStyles(first + row * columns + cell, this.cells),
      streamCell: (row: number, cell: number, range?: {readonly start: number; readonly length: number}) => this.streamAt(snapshot.firstPage, first + row * columns + cell, this.cells, range)} satisfies RetainedTable;
  }
  async image(snapshot: RetainedTextSnapshot, index: number) {
    const block = snapshot.firstBlock + index, at = BigInt(block * 6);
    const first = await this.blocks.get(at + 2n), last = await this.blocks.get(at + 3n);
    // An authored picture-only paragraph keeps its existing block layout.
    const inline = first !== undefined && last === first + 1n && await this.inlineImages.get(first * 5n + 1n);
    const images = inline ? this.inlineImages : this.images;
    const row = inline ? first * 5n : BigInt(block * 5), size = Number(await images.get(row + 1n));
    if (!size) return undefined;
    const cropBytes = await this.storage.read(Number(await images.get(row + 4n)), 32);
    const cropView = new DataView(cropBytes.buffer, cropBytes.byteOffset, cropBytes.byteLength);
    const crop: [number, number, number, number] = [cropView.getFloat64(0), cropView.getFloat64(8), cropView.getFloat64(16), cropView.getFloat64(24)];
    return {crop, position: Number(await images.get(row)), size, width: Number(await images.get(row + 2n)) / 20, height: Number(await images.get(row + 3n)) / 20};
  }
  async paragraphSpacing(snapshot: RetainedTextSnapshot, index: number) {
    const row = BigInt((snapshot.firstBlock + index) * 3);
    const context = await this.spacing.get(row + 2n);
    const before = await this.spacing.get(row) ?? 0n, after = await this.spacing.get(row + 1n) ?? 0n;
    return {...context === undefined ? {} : {context: {style: context / 2n, enabled: context % 2n === 1n}}, ...before % 4n ? {beforeAuto: before % 4n === 1n} : {}, before: before % 4n === 1n ? this.addParaTableSpacing ? 5 : index === 0 ? 0 : 14 : Number(before / 4n) / 20, ...after % 4n ? {afterAuto: after % 4n === 1n} : {}, after: after % 4n === 1n ? this.addParaTableSpacing ? 5 : 14 : Number(after / 4n) / 20};
  }
  async lineSpacing(snapshot: RetainedTextSnapshot, index: number): Promise<DocxLineSpacing | undefined> {
    const value = Number(await this.lineSpacings.get(BigInt(snapshot.firstBlock + index)) ?? 0n);
    return value ? {line: Math.floor(value / 4), rule: value % 4 === 1 ? "exact" : value % 4 === 2 ? "atLeast" : "auto"} : undefined;
  }
  async outline(snapshot: RetainedTextSnapshot, index: number) {
    const level = Number(await this.outlines.get(BigInt(snapshot.firstBlock + index)) ?? 0n);
    return level ? {level, title: this.streamBlock(snapshot, index)} : undefined;
  }
  async isHeading(): Promise<boolean> { return false; }
  async *styles(snapshot: RetainedTextSnapshot, index: number, ligatures = false) {
    yield* this.blockStyles(snapshot.firstBlock + index, this.blocks, ligatures);
  }
  private async *blockStyles(index: number, blocks: IntegerTable, ligatures = false) {
    const row = BigInt(index * 6);
    const start = Number(await blocks.get(row)), end = Number(await blocks.get(row + 1n));
    const first = Number(await blocks.get(row + 2n)), last = Number(await blocks.get(row + 3n));
    for (let run = first; run < last; run++) {
      this.signal.throwIfAborted();
      if ((run - first) % 256 === 255) await yieldTurn(this.signal);
      const at = BigInt(run * 24), from = Number(await this.runs.get(at));
      const to = Math.min(end, Number(await this.runs.get(at + 1n)));
      const flags = (await this.runs.get(at + 3n))!;
      const characterSize = Number(await this.namedCharacters.get(BigInt(run * 2 + 1)) ?? 0n);
      const rtfCharacterStyle: RtfStyle | undefined = characterSize ? JSON.parse(new TextDecoder().decode(await this.storage.read(Number(await this.namedCharacters.get(BigInt(run * 2))), characterSize))) : undefined;
      const spacing = Number(await this.runs.get(at + 15n));
      const characterSpacing = spacing ? Math.floor((spacing - 1) / 2) * (spacing % 2 ? 1 : -1) : undefined;
      const border = (await this.borderRuns.get(BigInt(run))) ?? 0n;
      const revisionRow = BigInt(run * 4), revisionId = Number(await this.revisionRuns.get(revisionRow) ?? 0n);
      const trackedChange = revisionId ? {kind: revisionId & 2 ? "deletion" as const : "insertion" as const, id: Math.floor(revisionId / 4),
        author: {position: Number(await this.revisionRuns.get(revisionRow + 1n)), size: Number(await this.revisionRuns.get(revisionRow + 2n))},
        date: rtfRevisionDate(Number(await this.revisionRuns.get(revisionRow + 3n)))} : undefined;
      const revision = !!(revisionId % 2);
      const rise = Number(await this.runs.get(at + 9n));
      const encodedPosition = Number(await this.runs.get(at + 17n));
      const position = Math.floor(encodedPosition / 2) * (encodedPosition % 2 ? -1 : 1) || undefined;
      const color = Number(await this.runs.get(at + 6n));
      const fontSize = Number(await this.runs.get(at + 14n));
      const sourceFontFamily = fontSize ? new TextDecoder().decode(await this.storage.read(Number(await this.runs.get(at + 13n)), fontSize)) : undefined;
      const fontSizeCs = Number(await this.runs.get(at + 19n));
      const fontFamilyCs = fontSizeCs ? new TextDecoder().decode(await this.storage.read(Number(await this.runs.get(at + 18n)), fontSizeCs)) : "Noto Sans";
      const dropdownId = Number(await this.dropdownRuns.get(BigInt(run)) ?? 0n), dropdownRow = BigInt(dropdownId * 5);
      const dropdown = dropdownId ? {selection: Number(await this.dropdowns.get(dropdownRow)),
        choices: {position: Number(await this.dropdowns.get(dropdownRow + 1n)), size: Number(await this.dropdowns.get(dropdownRow + 2n))},
        value: {position: Number(await this.dropdowns.get(dropdownRow + 3n)), size: Number(await this.dropdowns.get(dropdownRow + 4n))}} : undefined;
      const rubyId = Number(await this.rubyRuns.get(BigInt(run * 4)) ?? 0n);
      const ruby: DocxRuby | undefined = rubyId ? {id: rubyId, annotation: !!(await this.rubyRuns.get(BigInt(run * 4 + 1))),
        alignment: (["center", "distributeLetter", "distributeSpace", "left", "right"] as const)[Number(await this.rubyRuns.get(BigInt(run * 4 + 2)))]!,
        size: Number(await this.runs.get(at + 2n)) / 20, baseSize: Number(await this.rubyRuns.get(BigInt(run * 4 + 3))) / 2} : undefined;
      const documentFieldId = Number(await this.fieldRuns.get(BigInt(run)) ?? 0n);
      const field = Number(await this.runs.get(at + 10n));
      const referenceSize = Number(await this.referenceRuns.get(BigInt(run * 3 + 1)) ?? 0n);
      const reference: {id: number; target: string} | undefined = referenceSize ? JSON.parse(new TextDecoder().decode(await this.storage.read(Number(await this.referenceRuns.get(BigInt(run * 3))), referenceSize))) : undefined;
      const referenceUri = Number(await this.referenceRuns.get(BigInt(run * 3 + 2)) ?? 0n);
      const sequenceId = Number(await this.sequenceRuns.get(BigInt(run * 3)) ?? 0n);
      const documentField: DocxDocumentField | undefined = sequenceId ? JSON.parse(new TextDecoder().decode(await this.storage.read(Number(await this.sequenceRuns.get(BigInt(run * 3 + 1))), Number(await this.sequenceRuns.get(BigInt(run * 3 + 2)))))) : reference ? {name: "bookmark-page", fixed: false, ...reference} : field > 2 ? (field % 3 ? {name: "form-checkbox" as const, id: Math.floor(field / 3), fixed: false, checked: field % 3 === 2} : {name: "form-text" as const, id: field / 3, fixed: false}) : documentFieldId ? JSON.parse(new TextDecoder().decode(await this.storage.read(Number(await this.documentFields.get(BigInt(documentFieldId * 2))), Number(await this.documentFields.get(BigInt(documentFieldId * 2 + 1)))))) : undefined;
      const uriId = Number(await this.runs.get(at + 11n));
      const uriSize = uriId ? Number(await this.uris.get(BigInt(uriId * 2 + 1))) : 0;
      const imageAt = BigInt(run * 5), imageSize = Number(await this.inlineImages.get(imageAt + 1n));
      let crop: [number, number, number, number] | undefined;
      if (imageSize) {
        const bytes = await this.storage.read(Number(await this.inlineImages.get(imageAt + 4n)), 32);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        crop = [view.getFloat64(0), view.getFloat64(8), view.getFloat64(16), view.getFloat64(24)];
      }
      const shading = Number(await this.runs.get(at + 23n));
      const noteReference = Number(await this.noteReferences.get(BigInt(run)) ?? 0n);
      const noteId = Math.floor(noteReference / 2), noteKind = noteReference % 2 ? "endnote" as const : "footnote" as const;
      if (to > from || documentFieldId || sequenceId || field > 2 || start === end) yield {border: unpackRunBorder(border), borderNone: border === noRunBorder, trackedChange, revision, ...(noteId ? {noteId, noteKind} : {}), ...documentField?.name === "form-checkbox" && to > from ? {checkbox: documentField.checked} : {}, ...(ruby ? {ruby} : {}), ...(dropdown ? {dropdown} : {}), documentField, sourceFontFamily, fontFamilyCs, sizeCs: Number(await this.runs.get(at + 20n)) / 2, italicCs: !!(flags & 8388608n), boldCs: !!(flags & 4194304n), ...((field === 1 || field === 2) && flags >> 26n ? {pageFieldFormat: docxPageNumberFormats[Number(flags >> 26n) - 1]} : {}), pageField: field === 2 ? "PAGE" as const : field === 1 ? "NUMPAGES" as const : undefined, start: from - start, length: to - from,
        ...(imageSize ? {image: {crop, position: Number(await this.inlineImages.get(imageAt)), size: imageSize,
          width: Number(await this.inlineImages.get(imageAt + 2n)) / 20, height: Number(await this.inlineImages.get(imageAt + 3n)) / 20}} : {}),
        ...(reference && referenceUri ? {uri: {position: referenceUri, size: new TextEncoder().encode(`#${reference.target}`).length}} : uriSize ? {uri: {position: Number(await this.uris.get(BigInt(uriId * 2))), size: uriSize}} : {}),
        horizontalScale: Number(await this.runs.get(at + 16n)) || undefined,
        characterSpacing,
        shadow: flags & 1048576n ? true : flags & 2097152n ? false : undefined,
        ...(flags & 6144n ? {outline: !!(flags & 4096n)} : {}),
        language: rtfLanguages[Number(await this.runs.get(at + 21n)) % 65536],
        languageAsian: rtfLanguages[Math.floor(Number(await this.runs.get(at + 21n)) / 65536)], languageCs: rtfLanguages[Number(await this.runs.get(at + 22n))],
        hidden: flags & 65536n ? true : flags & 131072n ? false : undefined,
        smallCaps: flags & 1024n ? true : flags & 512n ? false : undefined,
        ...(flags & 64n ? {caps: !!(flags & 128n)} : {}),
        verticalAlign: flags & 16n ? "superscript" as const : flags & 32n ? "subscript" as const : undefined,
        position, baselineRise: position === undefined ? Math.floor(rise / 2) / 20 * (rise % 2 ? -1 : 1)
          : docxPosition(position, Number(await this.runs.get(at + 2n)) / 20, !!(flags & 1n), !!(await this.runs.get(at + 5n)), docxFontFamilies[Number(await this.runs.get(at + 4n))]).baselineRise,
        shading: shading > 1 ? (shading - 2).toString(16).padStart(6, "0") : shading === 1 ? false as const : undefined,
        highlight: (await this.runs.get(at + 12n)) ? (Number(await this.runs.get(at + 12n)) - 1).toString(16).padStart(6, "0") : false,
        strike: revision && trackedChange?.kind === "deletion" ? true : await this.runs.get(at + 7n) === 2n ? "double" as const : !!(await this.runs.get(at + 7n)),
        imprint: flags & 16384n ? true : flags & 32768n ? false : undefined,
        emboss: flags & 32768n ? false : undefined,
        underline: revision && trackedChange?.kind === "insertion" ? 1 : Number(await this.runs.get(at + 8n)),
        color: color === 0x1000000 ? undefined : color.toString(16).padStart(6, "0"),
        spaceExpansion: Number(await this.runs.get(at + 3n)) & 4 ? Number(await this.runs.get(at + 2n)) / 120 : 0,
        rtfNoLigatures: ligatures ? !!characterSpacing : undefined,
        rtfCharacterStyle,
        characterBoldReset: !!(flags & 33554432n), size: Number(await this.runs.get(at + 2n)) / 20, autoKerning: !!(Number(await this.runs.get(at + 3n)) & 2), ...(flags & 16777216n ? {boldReset: true} : {}), bold: !!(Number(await this.runs.get(at + 3n)) & 1), italic: !!(await this.runs.get(at + 5n)), fontFamily: docxFontFamilies[Number(await this.runs.get(at + 4n))]};
    }
  }
  async *stream(snapshot: RetainedTextSnapshot, separator = "\n"): AsyncGenerator<Uint8Array> {
    let separated = false;
    for (let index = 0; index < snapshot.count; index++) {
      if (await this.images.get(BigInt((snapshot.firstBlock + index) * 5 + 1))) continue;
      if (separated) yield new TextEncoder().encode(separator);
      separated = true;
      yield* this.streamBlock(snapshot, index);
    }
  }
  async *streamBlock(snapshot: RetainedTextSnapshot, index: number, range?: { readonly start: number; readonly length: number }): AsyncGenerator<Uint8Array> {
    const table = await this.table(snapshot, index);
    if (table) {
      for (let row = 0; row < table.rows; row++) {
        if (row) yield Uint8Array.of(10);
        for (let cell = 0; cell < table.columns; cell++) {
          if (cell) yield Uint8Array.of(9);
          yield* table.streamCell(row, cell);
        }
      }
      return;
    }
    yield* this.streamAt(snapshot.firstPage, snapshot.firstBlock + index, this.blocks, range);
  }
  private async *streamAt(firstPage: number, block: number, blocks: IntegerTable, range?: {readonly start: number; readonly length: number}): AsyncGenerator<Uint8Array> {
    const {storage, signal, pages} = this;
    const first = Number(await blocks.get(BigInt(block * 6))) + (range?.start ?? 0);
    const end = Math.min(Number(await blocks.get(BigInt(block * 6 + 1))), first + (range?.length ?? Infinity));
    for (let offset = first; offset < end;) {
      signal.throwIfAborted();
      const at = Number(await pages.get(BigInt(firstPage + Math.floor(offset / 4096))));
      const size = Math.min(4096 - offset % 4096, end - offset);
      yield new Uint8Array(await storage.read(at + offset % 4096, size));
      offset += size;
    }
  }
}
