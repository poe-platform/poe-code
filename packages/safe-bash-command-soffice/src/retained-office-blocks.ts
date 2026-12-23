import {docxTextAlignments, type DocxTextAlignment} from "./docx-text-alignment.js";
import {readDocxCommentPoints, type RetainedDocxComments} from "./retained-docx-comments.js";
import {readBookmarkRanges, type RetainedBookmark} from "./retained-docx-bookmarks.js";
import type { FootnoteLine } from "./docx-footnotes.js";
import type { OdpCellBorders } from "./odp-cell-borders.js";
import type { RetainedEllipse, RetainedLine, RetainedTextFrame } from "./retained-blocks.js";
import type { DocxPageSize } from "./docx-page-size.js";
import type {DocxCellVertical} from "./docx-cell-vertical.js";
import type { DocxLineSpacing } from "./docx-line-spacing.js";
import type { DocxParagraphBorder } from "./docx-paragraph-borders.js";
import { docxTabAlignments, type DocxTabStop } from "./docx-tab-stops.js";
import type { DocxPageBorders } from "./docx-page-borders.js";
import type { DocxTableBorders } from "./docx-table-borders.js";
import { docxFontFamilies } from "./docx-run-font.js";
import { odtFontFamily } from "./retained-odt-families.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { DocxIndent } from "./docx-indent.js";
import type { DocxStories, DocxStoryStyle } from "./docx-stories.js";
import type { DocxMathBox } from "./docx-math.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedDocxList, RetainedParagraphBox, RetainedTextSnapshot, RetainedTextBlocks, RetainedTable, RetainedImage, RetainedRectangle } from "./retained-blocks.js";
import type { OdtListElement } from "./retained-odt-lists.js";
import type { SofficeSnapshot } from "./retained-input.js";

/** Rows and cells append ordered slots; only the page offsets need a sparse index. */
class OfficeIndex {
  private readonly offsets: IntegerTable;
  private lastKey = -1n;
  private pageNumber = -1n;
  private page: BigUint64Array | undefined;
  private readPage: {number: bigint; view: DataView} | undefined;
  constructor(private readonly storage: PagedStorage) {
    this.offsets = new IntegerTable(storage);
  }
  async set(key: bigint, value: bigint): Promise<void> {
    this.storage.allocate(0); // Check the backing owner's cancellation/close, even for resident slots.
    if (key <= this.lastKey || key > 0xffffffffffffffffn || value < 0n || value >= 0xffffffffffffffffn) throw new RangeError("Invalid append-only office index value");
    const number = key >> 11n;
    if (number !== this.pageNumber) {
      if (this.page) {
        const offset = await this.storage.append(new Uint8Array(this.page.buffer));
        await this.offsets.set(this.pageNumber, BigInt(offset));
      }
      this.storage.allocate(0);
      this.page = new BigUint64Array(2048);
      this.pageNumber = number;
    }
    this.page![Number(key & 2047n)] = value + 1n;
    this.lastKey = key;
  }
  async get(key: bigint): Promise<bigint | undefined> {
    this.storage.allocate(0);
    if (key < 0n || key > 0xffffffffffffffffn) throw new RangeError("Invalid office index key");
    if (key > this.lastKey) return undefined;
    const number = key >> 11n, slot = Number(key & 2047n);
    let value: bigint;
    if (number === this.pageNumber) value = this.page![slot]!;
    else {
      let page = this.readPage;
      if (page?.number !== number) {
        const offset = await this.offsets.get(number);
        this.storage.allocate(0);
        if (offset === undefined) return undefined;
        const bytes = await this.storage.read(Number(offset), 16384);
        this.storage.allocate(0);
        if (bytes.length !== 16384) throw new RangeError("Truncated office index page");
        page = {number, view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)};
        this.readPage = page;
      }
      // Keep this read's page across awaits: concurrent readers can replace the cache.
      value = page.view.getBigUint64(slot * 8, true);
    }
    return value === 0n ? undefined : value - 1n;
  }
}

/** Body structure uses scalar storage handles; repeating stories are page-bounded. */
export class RetainedOfficeBlocks implements RetainedTextBlocks {
  hasStoryStyleReferences = false;
  resolveBookmarkReferences?: NonNullable<RetainedTextBlocks["resolveBookmarkReferences"]>;
  recordBookmarkPage?: NonNullable<RetainedTextBlocks["recordBookmarkPage"]>;
  resolveFooterSequences?: NonNullable<RetainedTextBlocks["resolveFooterSequences"]>;
  renumberFootnotes?: NonNullable<RetainedTextBlocks["renumberFootnotes"]>;
  noteNumbering: Partial<Record<"footnote" | "endnote", {format: string; start: number; restart: string}>> = {};
  writerPageGeometry?: boolean;
  propLineSpacingShrinksFirstLine?: boolean;
  addExternalLeading?: boolean;
  ignoreTabsAndBlanksForLineCalculation?: boolean;
  applyTextAttrToEmptyLineAtEndOfParagraph?: boolean;
  bodyTextOriginOffset?: number;
  bodyGlyphOriginOffset?: number;
  roundBodyFontHeight?: boolean;
  characterStyleDefinitions?: SofficeSnapshot | undefined;
  /** DOCX paragraph style identity -> retained name span and parent identity. */
  paragraphStyleDefinitions?: IntegerTable | undefined;
  /** Start block -> end block, title end block, outline depth, use index marks. */
  tablesOfContents?: IntegerTable;
  /** DOCX start block -> end block, alphabetical separators, run-in entries. */
  alphabeticalIndexes?: IntegerTable;
  /** DOCX bibliography start block -> exclusive end block of cached entries. */
  bibliographies?: IntegerTable;
  /** DOCX caption index start block -> end block, category storage position and size. */
  illustrationIndexes?: IntegerTable;
  documentCustomProperties?: SofficeSnapshot | undefined;
  documentVariableDeclarations?: SofficeSnapshot | undefined;
  docxCustomProperties?: SofficeSnapshot | undefined;
  docxVariables?: {values: IntegerTable; count: number};
  documentKeywords?: SofficeSnapshot | undefined;
  documentSubject?: SofficeSnapshot | undefined;
  documentDescription?: SofficeSnapshot | undefined;
  documentAuthor?: SofficeSnapshot | undefined;
  documentLastEditor?: SofficeSnapshot | undefined;
  documentTitle?: SofficeSnapshot | undefined;
  documentLanguage?: SofficeSnapshot | undefined;
  documentCreated?: SofficeSnapshot | undefined;
  documentModified?: SofficeSnapshot | undefined;
  documentLastPrinted?: SofficeSnapshot | undefined;
  documentRevision?: SofficeSnapshot | undefined;
  bookmarks?: NonNullable<RetainedTextBlocks["bookmarks"]>;
  bookmarkRanges?: (snapshot: RetainedTextSnapshot, index: number) => AsyncIterable<RetainedBookmark>;
  docxComments?: RetainedDocxComments;
  comments?: NonNullable<RetainedTextBlocks["comments"]>;
  stories?: DocxStories<{position: number; size: number}> | undefined;
  pageBorders?: DocxPageBorders;
  doNotExpandShiftReturn = false;
  justifyLinesWithShrinking = false;
  tabOverMargin?: boolean;
  paintHellOverHeaderFooter?: boolean;
  tabOverSpacing?: boolean;
  addParaTableSpacing?: boolean;
  defaultTabStop?: number;
  alignTabStopPosition = true;
  odtDefaultTabDistance?: number | undefined;
  defaultFont?: Pick<DocxStoryStyle, "size" | "fontFamily" | "sourceFontFamily" | "bold" | "italic"> & {fontFamilyAsian?: string | undefined};
  addParagraphSpacing = false;
  preserveTextCase = false;
  preserveHiddenText = false;
  retainTableNotes = false;
  hasUnsupportedOdtTable = false;
  authoredOdtTabStops = false;
  hasComments = false;
  slidesAndNotes = false;
  pageBackground?: string | undefined;
  slideBackground: string | undefined;
  notesPageSize: {width: number; height: number} | undefined;
  private readonly notesPageSizes: IntegerTable;
  private readonly slideBackgrounds: IntegerTable;
  pageSize: DocxPageSize = { width: 612, height: 792 };
  odtPageDimensions?: Pick<DocxPageSize, "width" | "height">;
  pageNumberStart: number | undefined;
  pageNumberFormat: string | undefined;
  private readonly pageNumberFormats: IntegerTable;
  private readonly pageNumberStarts: IntegerTable;
  private readonly pageSizes: IntegerTable;
  private readonly storySections: IntegerTable;
  private readonly borderSections: IntegerTable;
  private readonly blocks: IntegerTable;
  private readonly docxLists: IntegerTable;
  private readonly odtLists: IntegerTable;
  private readonly outlines: IntegerTable;
  private readonly pageOutlines: IntegerTable;
  private readonly notes: IntegerTable;
  private readonly paragraphFonts: IntegerTable;
  private readonly dropCaps: IntegerTable;
  private readonly lineSpacings: IntegerTable;
  private readonly directions: IntegerTable;
  private readonly textAlignments: IntegerTable;
  private readonly centeredLastLines: IntegerTable;
  private readonly hangingPunctuationValues: IntegerTable;
  private readonly hyphenation: IntegerTable;
  private readonly widows: IntegerTable;
  private readonly unsnapped: IntegerTable;
  private readonly suppressedLineNumbers: IntegerTable;
  private readonly keptLines: IntegerTable;
  private readonly keeps: IntegerTable;
  hasAlignedTextFrames = false;
  hasKeepNext = false;
  private readonly textFrames: IntegerTable;
  private readonly fills: IntegerTable;
  private readonly spacing: IntegerTable;
  private readonly endnoteSeparators: IntegerTable;
  private readonly paragraphBoxes: IntegerTable;
  private readonly paragraphBorders: IntegerTable;
  private readonly tableWidths: IntegerTable;
  private readonly tableBorderModels: IntegerTable;
  private readonly tableAlignments: IntegerTable;
  private readonly tableBidiVisuals: IntegerTable;
  private readonly tableIndents: IntegerTable;
  private readonly rows: IntegerTable | OfficeIndex;
  private readonly minimumRowHeights: IntegerTable;
  private readonly sharedTopMargins: IntegerTable;
  private readonly sharedBottomMargins: IntegerTable;
  private readonly tableBorders: IntegerTable;
  private readonly cells: IntegerTable | OfficeIndex;
  private readonly cellBackgrounds: IntegerTable;
  private readonly cellLayouts: IntegerTable;
  private readonly cellParagraphs: IntegerTable;
  private readonly cellAlignments: IntegerTable;
  private readonly cellBorders: IntegerTable;
  private readonly cellVerticals: IntegerTable;
  private readonly cellColSpans: IntegerTable;
  private readonly cellRowSpans: IntegerTable;
  private readonly images: IntegerTable;
  private readonly cellImages: IntegerTable;
  private imageCount = 0;
  private count = 0;
  private rowCount = 0;
  private cellCount = 0;
  private tableFirst = 0;
  private rowFirst = 0;
  private columns = 0;
  constructor(private readonly storage: PagedStorage, private readonly signal: AbortSignal) {
    this.minimumRowHeights = new IntegerTable(storage);
    this.sharedTopMargins = new IntegerTable(storage);
    this.sharedBottomMargins = new IntegerTable(storage);
    this.textFrames = new IntegerTable(storage);
    this.dropCaps = new IntegerTable(storage);
    this.docxLists = new IntegerTable(storage);
    this.odtLists = new IntegerTable(storage);
    this.directions = new IntegerTable(storage);
    this.textAlignments = new IntegerTable(storage);
    this.centeredLastLines = new IntegerTable(storage);
    this.hangingPunctuationValues = new IntegerTable(storage);
    this.hyphenation = new IntegerTable(storage);
    this.widows = new IntegerTable(storage);
    this.unsnapped = new IntegerTable(storage);
    this.suppressedLineNumbers = new IntegerTable(storage);
    this.images = new IntegerTable(storage);
    this.cellImages = new IntegerTable(storage);
    this.cellLayouts = new IntegerTable(storage);
    this.cellParagraphs = new IntegerTable(storage);
    this.cellAlignments = new IntegerTable(storage);
    this.cellBorders = new IntegerTable(storage);
    this.cellBackgrounds = new IntegerTable(storage);
    this.cellVerticals = new IntegerTable(storage);
    this.cellColSpans = new IntegerTable(storage);
    this.cellRowSpans = new IntegerTable(storage);
    this.pageSizes = new IntegerTable(storage);
    this.slideBackgrounds = new IntegerTable(storage);
    this.notesPageSizes = new IntegerTable(storage);
    this.storySections = new IntegerTable(storage);
    this.borderSections = new IntegerTable(storage);
    this.pageNumberStarts = new IntegerTable(storage);
    this.pageNumberFormats = new IntegerTable(storage);
    this.tableWidths = new IntegerTable(storage);
    this.tableBorderModels = new IntegerTable(storage);
    this.tableAlignments = new IntegerTable(storage);
    this.tableBidiVisuals = new IntegerTable(storage);
    this.tableIndents = new IntegerTable(storage);
    this.tableBorders = new IntegerTable(storage);
    this.outlines = new IntegerTable(storage);
    this.pageOutlines = new IntegerTable(storage);
    this.notes = new IntegerTable(storage);
    this.paragraphFonts = new IntegerTable(storage);
    this.lineSpacings = new IntegerTable(storage);
    this.keptLines = new IntegerTable(storage);
    this.keeps = new IntegerTable(storage);
    this.spacing = new IntegerTable(storage);
    this.endnoteSeparators = new IntegerTable(storage);
    this.fills = new IntegerTable(storage);
    this.paragraphBoxes = new IntegerTable(storage);
    this.paragraphBorders = new IntegerTable(storage);
    this.blocks = new IntegerTable(storage);
    this.rows = storage.memoryBudget ? new IntegerTable(storage) : new OfficeIndex(storage);
    this.cells = storage.memoryBudget ? new IntegerTable(storage) : new OfficeIndex(storage);
  }
  snapshot(): RetainedTextSnapshot { return { firstPage: 0, firstBlock: 0, count: this.count }; }
  async setPageOutline(index: number, title: AsyncIterable<Uint8Array>): Promise<void> {
    const position = this.storage.allocate(0);
    let size = 0;
    for await (const bytes of title) {
      await yieldTurn(this.signal);
      await this.storage.append(bytes); size += bytes.length;
    }
    await this.pageOutlines.set(BigInt(index * 2), BigInt(position));
    await this.pageOutlines.set(BigInt(index * 2 + 1), BigInt(size));
  }
  async pageOutline(snapshot: RetainedTextSnapshot, index: number): Promise<AsyncIterable<Uint8Array> | undefined> {
    const key = (snapshot.firstBlock + index) * 2, size = Number(await this.pageOutlines.get(BigInt(key + 1)));
    if (!size) return undefined;
    return this.read(Number(await this.pageOutlines.get(BigInt(key))), size);
  }
  async setOutline(first: number, end: number, level: number): Promise<void> {
    if (!level) return;
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      const kind = await this.blocks.get(BigInt(index * 4));
      if ((kind === 0n || kind === 1n) && await this.blocks.get(BigInt(index * 4 + 2))) {
        await this.outlines.set(BigInt(index * 2), BigInt(level));
        await this.outlines.set(BigInt(index * 2 + 1), BigInt(end));
        break;
      }
    }
  }
  async outline(snapshot: RetainedTextSnapshot, index: number) {
    const first = snapshot.firstBlock + index, level = Number(await this.outlines.get(BigInt(first * 2)));
    if (!level) return undefined;
    const end = Number(await this.outlines.get(BigInt(first * 2 + 1)));
    return {level, title: this.outlineTitle(snapshot, first, end)};
  }
  private async *outlineTitle(snapshot: RetainedTextSnapshot, first: number, end: number): AsyncGenerator<Uint8Array> {
    let separated = false;
    for (let block = first; block < end; block++) {
      this.signal.throwIfAborted();
      const kind = await this.blocks.get(BigInt(block * 4));
      if (kind !== 0n && kind !== 1n) continue;
      if (separated) yield Uint8Array.of(32);
      yield* this.streamBlock(snapshot, block - snapshot.firstBlock);
      separated = true;
    }
  }
  async setParagraphBox(index: number, box: RetainedParagraphBox | undefined): Promise<void> {
    if (!box || !Object.values(box.borders).some(Boolean) && !Object.values(box.padding).some(Boolean)) return;
    this.signal.throwIfAborted();
    const bytes = new TextEncoder().encode(JSON.stringify(box));
    await this.paragraphBoxes.set(BigInt(index * 2), BigInt(await this.storage.append(bytes)));
    await this.paragraphBoxes.set(BigInt(index * 2 + 1), BigInt(bytes.length));
  }
  async paragraphBox(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedParagraphBox | undefined> {
    const key = (snapshot.firstBlock + index) * 2, size = Number(await this.paragraphBoxes.get(BigInt(key + 1)));
    if (!size) return undefined;
    return JSON.parse(new TextDecoder().decode(await this.storage.read(Number(await this.paragraphBoxes.get(BigInt(key))), size)));
  }
  async setParagraphFill(first: number, end: number, fill: string | undefined): Promise<void> {
    if (fill === undefined) return;
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      await this.fills.set(BigInt(index), BigInt(Number.parseInt(fill, 16)) + 1n);
      if ((index - first + 1) % 256 === 0) await yieldTurn(this.signal);
    }
  }
  async paragraphFill(snapshot: RetainedTextSnapshot, index: number): Promise<string | undefined> {
    const value = await this.fills.get(BigInt(snapshot.firstBlock + index));
    return value ? (value - 1n).toString(16).padStart(6, "0") : undefined;
  }
  async setEndnoteSeparator(index: number, height: number): Promise<void> {
    // Zero-height entries identify following endnote paragraphs without a rule.
    await this.endnoteSeparators.set(BigInt(index), BigInt(Math.round(height * 20)) + 1n);
  }
  async endnoteSeparator(snapshot: RetainedTextSnapshot, index: number): Promise<number | undefined> {
    const value = await this.endnoteSeparators.get(BigInt(snapshot.firstBlock + index));
    return value ? Number(value - 1n) / 20 : undefined;
  }
  async setParagraphSpacing(first: number, last: number, before: number | undefined, after: number | undefined, context?: bigint): Promise<void> {
    // Zero is the absent entry; keep explicit zero distinct from the layout default.
    if (before !== undefined) await this.spacing.set(BigInt(first * 3), BigInt(Math.round(before * 20)) + 1n);
    if (after !== undefined) await this.spacing.set(BigInt(last * 3 + 1), BigInt(Math.round(after * 20)) + 1n);
    if (context !== undefined) for (let index = first; index <= last; index++) {
      this.signal.throwIfAborted();
      await this.spacing.set(BigInt(index * 3 + 2), context);
      if ((index - first + 1) % 256 === 0) await yieldTurn(this.signal);
    }
  }
  async paragraphSpacing(snapshot: RetainedTextSnapshot, index: number) {
    const key = (snapshot.firstBlock + index) * 3;
    const context = await this.spacing.get(BigInt(key + 2));
    const before = await this.spacing.get(BigInt(key)), after = await this.spacing.get(BigInt(key + 1));
    return {before: before ? Number(before - 1n) / 20 : undefined, after: after ? Number(after - 1n) / 20 : undefined,
      context: context === undefined ? undefined : {style: context / 2n, enabled: context % 2n === 1n}};
  }
  async setBottomBorder(index: number, border: DocxParagraphBorder): Promise<void> {
    await this.paragraphBorders.set(BigInt(index * 3), BigInt(border.width * 8));
    await this.paragraphBorders.set(BigInt(index * 3 + 1), BigInt(parseInt(border.color, 16)));
    await this.paragraphBorders.set(BigInt(index * 3 + 2), BigInt(border.space));
  }
  async bottomBorder(snapshot: RetainedTextSnapshot, index: number): Promise<DocxParagraphBorder | undefined> {
    const key = (snapshot.firstBlock + index) * 3, width = Number(await this.paragraphBorders.get(BigInt(key))) / 8;
    if (!width) return undefined;
    return {width, color: Number(await this.paragraphBorders.get(BigInt(key + 1))).toString(16).padStart(6, "0"), space: Number(await this.paragraphBorders.get(BigInt(key + 2)))};
  }
  async addFootnotes(lines: FootnoteLine<RetainedImage>[]): Promise<void> {
    if (!lines.length) return;
    const bytes = new TextEncoder().encode(JSON.stringify(lines)), position = this.storage.allocate(bytes.length);
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      this.signal.throwIfAborted();
      await this.storage.write(position + offset, bytes.subarray(offset, offset + 16384));
    }
    await this.notes.set(BigInt(this.count * 2), BigInt(position));
    await this.notes.set(BigInt(this.count * 2 + 1), BigInt(bytes.length));
  }
  async footnotes(snapshot: RetainedTextSnapshot, index: number): Promise<FootnoteLine<RetainedImage>[]> {
    const key = (snapshot.firstBlock + index) * 2, size = Number(await this.notes.get(BigInt(key + 1)) ?? 0n);
    if (!size) return [];
    const position = Number(await this.notes.get(BigInt(key))), decoder = new TextDecoder();
    let json = "";
    for await (const bytes of this.read(position, size)) json += decoder.decode(bytes, {stream: true});
    return JSON.parse(json + decoder.decode());
  }
  async addRectangle(rectangle: RetainedRectangle): Promise<void> {
    const dashOffset = 96 + (rectangle.corners?.length ?? 0) * 16;
    const bytes = new Uint8Array(dashOffset + rectangle.dash.length * 8), view = new DataView(bytes.buffer);
    [rectangle.x, rectangle.y, rectangle.width, rectangle.height, rectangle.color, rectangle.opacity, rectangle.stroke, rectangle.strokeWidth, rectangle.strokeOpacity, rectangle.cornerRadius, rectangle.lineJoin, rectangle.cap].forEach((value, index) => view.setFloat64(index * 8, value));
    rectangle.corners?.forEach(({x, y}, index) => { view.setFloat64(96 + index * 16, x); view.setFloat64(104 + index * 16, y); });
    rectangle.dash.forEach((value, index) => view.setFloat64(dashOffset + index * 8, value));
    await this.record(9, await this.storage.append(bytes), bytes.length, rectangle.dash.length);
  }
  async rectangle(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedRectangle | undefined> {
    const block = (snapshot.firstBlock + index) * 4;
    if (await this.blocks.get(BigInt(block)) !== 9n) return undefined;
    const size = Number(await this.blocks.get(BigInt(block + 2)));
    const bytes = await this.storage.read(Number(await this.blocks.get(BigInt(block + 1))), size), view = new DataView(bytes.buffer, bytes.byteOffset, size);
    const dashCount = Number(await this.blocks.get(BigInt(block + 3))), dashOffset = size - dashCount * 8;
    const dash = Array.from({length: dashCount}, (_, index) => view.getFloat64(dashOffset + index * 8));
    const corners = dashOffset > 96 ? Array.from({length: (dashOffset - 96) / 16}, (_, index) => ({x: view.getFloat64(96 + index * 16), y: view.getFloat64(104 + index * 16)})) : undefined;
    return {x: view.getFloat64(0), y: view.getFloat64(8), width: view.getFloat64(16), height: view.getFloat64(24), corners, cornerRadius: view.getFloat64(72), lineJoin: view.getFloat64(80), cap: view.getFloat64(88), dash, color: view.getFloat64(32), opacity: view.getFloat64(40), stroke: view.getFloat64(48), strokeWidth: view.getFloat64(56), strokeOpacity: view.getFloat64(64)};
  }
  async setTextFrame(frame: RetainedTextFrame): Promise<void> {
    const bytes = new Uint8Array(128), view = new DataView(bytes.buffer);
    [frame.x, frame.y, frame.width, frame.height, Number(frame.first)].forEach((value, index) => view.setFloat64(index * 8, value));
    view.setFloat64(40, frame.verticalAlign === "middle" ? 1 : frame.verticalAlign === "bottom" ? 2 : 0);
    view.setFloat64(48, frame.rotation);
    if (frame.word) {
      view.setFloat64(56, frame.word.id + 1);
      view.setFloat64(64, frame.word.anchor === "inline" ? 1 : 2);
      view.setFloat64(72, Number(frame.word.horizontalRelativeFrom === "margin") + Number(frame.word.verticalRelativeFrom === "paragraph") * 2);
      [frame.word.insets.left, frame.word.insets.right, frame.word.insets.top, frame.word.insets.bottom].forEach((value, index) => view.setFloat64(80 + index * 8, value));
    }
    view.setFloat64(112, Number(frame.writer ?? false)); view.setFloat64(120, frame.anchor === undefined ? -1 : frame.anchor);
    this.hasAlignedTextFrames ||= !!view.getFloat64(40);
    const position = await this.storage.append(bytes);
    await this.textFrames.set(BigInt(this.count), BigInt(position) + 1n);
  }
  async textFrame(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedTextFrame | undefined> {
    const pointer = await this.textFrames.get(BigInt(snapshot.firstBlock + index));
    if (!pointer) return undefined;
    const bytes = await this.storage.read(Number(pointer - 1n), 128), view = new DataView(bytes.buffer, bytes.byteOffset, 128);
    const frame: RetainedTextFrame = {writer: !!view.getFloat64(112), anchor: view.getFloat64(120) < 0 ? undefined : view.getFloat64(120), x: view.getFloat64(0), y: view.getFloat64(8), width: view.getFloat64(16), height: view.getFloat64(24), first: !!view.getFloat64(32), rotation: view.getFloat64(48), verticalAlign: view.getFloat64(40) === 1 ? "middle" : view.getFloat64(40) === 2 ? "bottom" : undefined};
    if (view.getFloat64(56)) frame.word = {
      id: view.getFloat64(56) - 1, anchor: view.getFloat64(64) === 1 ? "inline" : "floating",
      horizontalRelativeFrom: view.getFloat64(72) & 1 ? "margin" : "page", verticalRelativeFrom: view.getFloat64(72) & 2 ? "paragraph" : "page",
      insets: {left: view.getFloat64(80), right: view.getFloat64(88), top: view.getFloat64(96), bottom: view.getFloat64(104)}
    };
    return frame;
  }
  async setDocxList(list: RetainedDocxList): Promise<void> {
    const bytes = new TextEncoder().encode(JSON.stringify(list));
    const position = this.storage.allocate(4 + bytes.length), header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, bytes.length);
    await this.storage.write(position, header);
    await this.storage.write(position + 4, bytes);
    await this.docxLists.set(BigInt(this.count), BigInt(position));
  }
  async docxList(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedDocxList | undefined> {
    const position = await this.docxLists.get(BigInt(snapshot.firstBlock + index));
    if (position === undefined) return undefined;
    const header = await this.storage.read(Number(position), 4);
    const size = new DataView(header.buffer, header.byteOffset, 4).getUint32(0);
    return JSON.parse(new TextDecoder().decode(await this.storage.read(Number(position) + 4, size))) as RetainedDocxList;
  }
  async setOdtList(list: NonNullable<OdtListElement["list"]>): Promise<void> {
    const bytes = new TextEncoder().encode(JSON.stringify(list));
    const position = this.storage.allocate(4 + bytes.length), header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, bytes.length);
    await this.storage.write(position, header);
    await this.storage.write(position + 4, bytes);
    await this.odtLists.set(BigInt(this.count), BigInt(position));
  }
  async odtList(snapshot: RetainedTextSnapshot, index: number): Promise<OdtListElement["list"]> {
    const position = await this.odtLists.get(BigInt(snapshot.firstBlock + index));
    if (position === undefined) return undefined;
    const header = await this.storage.read(Number(position), 4);
    const size = new DataView(header.buffer, header.byteOffset, 4).getUint32(0);
    return JSON.parse(new TextDecoder().decode(await this.storage.read(Number(position) + 4, size))) as OdtListElement["list"];
  }
  async paragraph(span: SofficeSnapshot, heading: boolean, styles?: SofficeSnapshot, styleOffset = 0, alignment?: "center" | "right" | "both" | "distribute", indent?: DocxIndent, tabStops: DocxTabStop[] = []): Promise<void> {
    let pointer = 0;
    if (styles?.size || alignment || indent || tabStops.length) {
      pointer = this.storage.allocate(64 + tabStops.length * 32);
      const bytes = new Uint8Array(64 + tabStops.length * 32), view = new DataView(bytes.buffer);
      // Positive leader codes are Word enums; negative codes retain one ODT
      // fill character in the same fixed-size tab record.
      // Automatic ODT stops are always left-aligned; a negative alignment slot
      // retains their interval without enlarging the bounded tab record.
      for (const [field, value] of [styles?.position ?? 0, styles?.size ?? 0, styleOffset, alignment === "center" ? 1 : alignment === "right" ? 2 : alignment === "both" ? 3 : alignment === "distribute" ? 4 : 0, indent?.left ?? 0, indent?.firstLine ?? 0, indent?.right ?? 0, tabStops.length, ...tabStops.flatMap(stop => [stop.position, stop.automaticInterval ? -stop.automaticInterval : docxTabAlignments.indexOf(stop.alignment), stop.leaderCharacter ? -stop.leaderCharacter.charCodeAt(0) : stop.leader === "dot" ? 1 : stop.leader === "underscore" ? 2 : stop.leader === "hyphen" ? 3 : stop.leader === "middleDot" ? 4 : 0, stop.decimalCharacter?.charCodeAt(0) ?? 0])].entries()) view.setFloat64(field * 8, value);
      await this.storage.write(pointer, bytes);
    }
    await this.record(heading ? 1 : 0, span.position, span.size, pointer);
  }
  async tabStops(snapshot: RetainedTextSnapshot, index: number): Promise<DocxTabStop[]> {
    const pointer = Number(await this.blocks.get(BigInt((snapshot.firstBlock + index) * 4 + 3)));
    if (!pointer) return [];
    const countBytes = await this.storage.read(pointer + 56, 8);
    const count = new DataView(countBytes.buffer, countBytes.byteOffset, 8).getFloat64(0);
    if (!count) return [];
    const bytes = await this.storage.read(pointer + 64, count * 32), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return Array.from({length: count}, (_, i) => {
      const alignment = view.getFloat64(i * 32 + 8), leader = view.getFloat64(i * 32 + 16), decimal = view.getFloat64(i * 32 + 24);
      return {position: view.getFloat64(i * 32), alignment: docxTabAlignments[Math.max(0, alignment)]!,
        ...(alignment < 0 ? {automaticInterval: -alignment} : {}),
        leader: leader === 1 ? "dot" : leader === 2 ? "underscore" : leader === 3 ? "hyphen" : leader === 4 ? "middleDot" : undefined,
        ...(leader < 0 ? {leaderCharacter: String.fromCharCode(-leader)} : {}),
        ...(decimal ? {decimalCharacter: String.fromCharCode(decimal)} : {})};
    });
  }
  async setImageAlignment(first: number, end: number, alignment: bigint): Promise<void> {
    for (let index = first; index < end; index++) {
      await yieldTurn(this.signal);
      const block = BigInt(index * 4);
      if (await this.blocks.get(block) !== 3n) continue;
      const bytes = new Uint8Array(64);
      new DataView(bytes.buffer).setFloat64(24, Number(alignment));
      await this.blocks.set(block + 3n, BigInt(await this.storage.append(bytes)));
    }
  }
  async alignment(snapshot: RetainedTextSnapshot, index: number): Promise<"center" | "right" | "both" | "distribute" | undefined> {
    const pointer = Number(await this.blocks.get(BigInt((snapshot.firstBlock + index) * 4 + 3)));
    if (!pointer) return undefined;
    const bytes = await this.storage.read(pointer + 24, 8), value = new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0);
    return value === 1 ? "center" : value === 2 ? "right" : value === 3 ? "both" : value === 4 ? "distribute" : undefined;
  }
  async indent(snapshot: RetainedTextSnapshot, index: number): Promise<DocxIndent | undefined> {
    const pointer = Number(await this.blocks.get(BigInt((snapshot.firstBlock + index) * 4 + 3)));
    if (!pointer) return undefined;
    const bytes = await this.storage.read(pointer + 32, 24), view = new DataView(bytes.buffer, bytes.byteOffset, 24);
    return {left: view.getFloat64(0), firstLine: view.getFloat64(8), right: view.getFloat64(16)};
  }
  async setKeepNext(first: number, end: number): Promise<void> {
    this.hasKeepNext = true;
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      await this.keeps.set(BigInt(index), 1n);
      if ((index - first + 1) % 256 === 0) await yieldTurn(this.signal);
    }
  }
  async keepNext(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.keeps.get(BigInt(snapshot.firstBlock + index)) === 1n;
  }
  hasKeepLines = false;
  async setKeepLines(first: number, end: number): Promise<void> {
    this.hasKeepLines = true;
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      await this.keptLines.set(BigInt(index), 1n);
      if ((index - first + 1) % 256 === 0) await yieldTurn(this.signal);
    }
  }
  async keepLines(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.keptLines.get(BigInt(snapshot.firstBlock + index)) === 1n;
  }
  async setHangingPunctuation(first: number, end: number, enabled: boolean): Promise<void> {
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      await this.hangingPunctuationValues.set(BigInt(index), BigInt(enabled));
      if ((index - first + 1) % 256 === 0) await yieldTurn(this.signal);
    }
  }
  async hangingPunctuation(snapshot: RetainedTextSnapshot, index: number): Promise<boolean | undefined> {
    const value = await this.hangingPunctuationValues.get(BigInt(snapshot.firstBlock + index));
    return value === undefined ? undefined : value === 1n;
  }
  async setUnsnapped(first: number, end: number): Promise<void> {
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      await this.unsnapped.set(BigInt(index), 1n);
      if ((index - first + 1) % 256 === 0) await yieldTurn(this.signal);
    }
  }
  async snapToGrid(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.unsnapped.get(BigInt(snapshot.firstBlock + index)) !== 1n;
  }
  async setSuppressLineNumbers(first: number, end: number): Promise<void> {
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      await this.suppressedLineNumbers.set(BigInt(index), 1n);
      if ((index - first + 1) % 256 === 0) await yieldTurn(this.signal);
    }
  }
  async suppressLineNumbers(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.suppressedLineNumbers.get(BigInt(snapshot.firstBlock + index)) === 1n;
  }
  async setHyphenation(first: number, end: number): Promise<void> {
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      await this.hyphenation.set(BigInt(index), 1n);
      if ((index - first + 1) % 256 === 0) await yieldTurn(this.signal);
    }
  }
  async autoHyphenation(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.hyphenation.get(BigInt(snapshot.firstBlock + index)) === 1n;
  }
  async setWidowControl(first: number, end: number): Promise<void> {
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      await this.widows.set(BigInt(index), 1n);
      if ((index - first + 1) % 256 === 0) await yieldTurn(this.signal);
    }
  }
  async widowControl(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.widows.get(BigInt(snapshot.firstBlock + index)) === 1n;
  }
  async setParagraphFont(first: number, end: number, font: bigint, source: SofficeSnapshot): Promise<void> {
    for (let index = first; index < end; index++) {
      await yieldTurn(this.signal);
      await this.paragraphFonts.set(BigInt(index * 3), font);
      await this.paragraphFonts.set(BigInt(index * 3 + 1), BigInt(source.position));
      await this.paragraphFonts.set(BigInt(index * 3 + 2), BigInt(source.size));
    }
  }
  async setDropCap(index: number, cap: {lines: number; length: number; distance: number}): Promise<void> {
    const bytes = new Uint8Array(24), view = new DataView(bytes.buffer);
    view.setFloat64(0, cap.lines); view.setFloat64(8, cap.length); view.setFloat64(16, cap.distance);
    await this.dropCaps.set(BigInt(index), BigInt(await this.storage.append(bytes)));
  }
  async dropCap(snapshot: RetainedTextSnapshot, index: number): Promise<import("./retained-blocks.js").RetainedDropCap | undefined> {
    const position = await this.dropCaps.get(BigInt(snapshot.firstBlock + index));
    if (position === undefined) return undefined;
    const bytes = await this.storage.read(Number(position), 24), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {lines: view.getFloat64(0), length: view.getFloat64(8), distance: view.getFloat64(16)};
  }
  async paragraphFont(snapshot: RetainedTextSnapshot, index: number): Promise<{size: number | undefined; bold: boolean; italic: boolean; rtfBold: boolean; rtfItalic: boolean; sourceFontFamily?: string | undefined; color?: string | undefined}> {
    const key = BigInt((snapshot.firstBlock + index) * 3);
    const font = await this.paragraphFonts.get(key) ?? 0n;
    const position = Number(await this.paragraphFonts.get(key + 1n) ?? 0n), length = Number(await this.paragraphFonts.get(key + 2n) ?? 0n);
    const rgb = Number((font >> 17n) & 33554431n);
    return {...(rgb ? {color: ((rgb - 1) & 0xffffff).toString(16).padStart(6, "0")} : {}), size: Number((font >> 5n) & 2047n) / 2 || undefined, bold: !!(font & 2n), italic: !!(font & 4n), rtfBold: !!(font & 8n), rtfItalic: !!(font & 16n),
      sourceFontFamily: length ? new TextDecoder().decode(await this.storage.read(position, length)) : undefined};
  }
  async setLineSpacing(first: number, end: number, value: DocxLineSpacing | undefined): Promise<void> {
    if (value === undefined) return;
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      // The low two bits preserve the rule in the unsigned scalar storage record.
      await this.lineSpacings.set(BigInt(index), BigInt(value.line) * 4n + (value.rule === "leading" ? 3n : value.rule === "atLeast" ? 2n : value.rule === "exact" ? 1n : 0n));
      if ((index - first + 1) % 256 === 0) await yieldTurn(this.signal);
    }
  }
  async setTextAlignment(first: number, end: number, alignment: bigint | undefined): Promise<void> {
    if (alignment === undefined) return;
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      await this.textAlignments.set(BigInt(index), alignment);
    }
  }
  async textAlignment(snapshot: RetainedTextSnapshot, index: number): Promise<DocxTextAlignment | undefined> {
    const value = await this.textAlignments.get(BigInt(snapshot.firstBlock + index));
    return value === undefined ? undefined : docxTextAlignments[Number(value)];
  }
  async setCenterLastLine(first: number, end: number): Promise<void> {
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      await this.centeredLastLines.set(BigInt(index), 1n);
    }
  }
  async centerLastLine(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.centeredLastLines.get(BigInt(snapshot.firstBlock + index)) === 1n;
  }
  async setDirection(first: number, end: number, rtl: boolean): Promise<void> {
    if (!rtl) return;
    for (let index = first; index < end; index++) {
      this.signal.throwIfAborted();
      await this.directions.set(BigInt(index), 1n);
    }
  }
  async direction(snapshot: RetainedTextSnapshot, index: number): Promise<"ltr" | "rtl"> {
    return await this.directions.get(BigInt(snapshot.firstBlock + index)) === 1n ? "rtl" : "ltr";
  }
  async lineSpacing(snapshot: RetainedTextSnapshot, index: number): Promise<DocxLineSpacing | undefined> {
    const value = Number(await this.lineSpacings.get(BigInt(snapshot.firstBlock + index)));
    return value ? {line: Math.floor(value / 4), rule: value % 4 === 3 ? "leading" : value % 4 === 2 ? "atLeast" : value % 4 === 1 ? "exact" : "auto"} : undefined;
  }
  async *styles(snapshot: RetainedTextSnapshot, index: number): ReturnType<NonNullable<RetainedTextBlocks["styles"]>> {
    const pointer = Number(await this.blocks.get(BigInt((snapshot.firstBlock + index) * 4 + 3)));
    if (!pointer) return;
    const bytes = await this.storage.read(pointer, 24), view = new DataView(bytes.buffer, bytes.byteOffset, 24);
    const list = await this.odtList(snapshot, index);
    if ((list?.bullet || list?.numbering) && await this.textFrame(snapshot, index)) {
      const {docxFontAscent, docxFontDescent} = await import("./docx-font-height.js");
      const body = await this.readStyles(view.getFloat64(0), view.getFloat64(8), view.getFloat64(16)).next();
      const style = body.done ? undefined : body.value;
      const bodySize = style?.size ?? 18;
      // Impress defaults to 45%; authored percentages belong to each list level.
      // Writer lists never enter this presentation-frame path.
      const size = list.relativeSize !== undefined ? bodySize * list.relativeSize / 100 : list.numbering?.size ?? bodySize * 0.45;
      const fontFamily = odtFontFamily(list.bullet?.font ?? list.numbering?.font);
      // Impress centers the symbol's font band within the first text line,
      // then paints it with bottom alignment rather than on the body baseline.
      // Implicit Noto Sans and explicit Noto Sans/Serif use the same metrics:
      // ascent 1069, descent 293, units/em 1000. Per-glyph fallback (e.g.
      // DejaVu's diamond) does not change that logical font's bottom anchor.
      let markerFont = list.bullet?.font?.split(",")[0]?.trim().toLowerCase();
      if (markerFont && (markerFont[0] === "'" || markerFont[0] === '"') && markerFont.at(-1) === markerFont[0]) markerFont = markerFont.slice(1, -1);
      const markerBand = markerFont === undefined || markerFont === "noto sans" || markerFont === "noto serif" ? size * (1069 - 293) / 1000
        : docxFontAscent(size, false, false, fontFamily) - docxFontDescent(size, false, false, fontFamily);
      const baselineRise = list.bullet ? (docxFontAscent(bodySize, !!style?.bold, !!style?.italic, style?.fontFamily)
        - docxFontDescent(bodySize, !!style?.bold, !!style?.italic, style?.fontFamily)
        - markerBand) / 2 : 0;
      const label = list.bullet?.character ?? list.label.slice(0, list.label.length - list.numbering!.separator.length);
      // Include the generated tab so layout can distinguish it from body tabs.
      const length = new TextEncoder().encode(label).length + (list.label.endsWith("\t") ? 1 : 0);
      yield {start: 0, length, bold: false, italic: false, fontFamily, size, baselineRise, autoKerning: !!list.numbering, presentationMarker: true};
    }
    const endnote = await this.endnoteSeparator(snapshot, index) !== undefined;
    let pending: ReturnType<RetainedOfficeBlocks["readStyles"]> extends AsyncIterable<infer T> ? T | undefined : never;
    for await (const current of this.readStyles(view.getFloat64(0), view.getFloat64(8), view.getFloat64(16))) {
      if (pending && pending.start + pending.length === current.start && (pending.rotation && (await import("./docx-character-rotation.js")).sameRotatedRun(pending, current)
        || endnote && pending.uri?.position === current.uri?.position && pending.uri?.size === current.uri?.size
          && !pending.markerAdvance && !pending.image && !pending.math && !pending.pageField && (await import("./docx-run-size.js")).sameDocxRunProperties(pending, current))) pending.length += current.length;
      else { if (pending) yield pending; pending = current; }
    }
    if (pending) yield pending;
  }
  async *odtComments(snapshot: RetainedTextSnapshot, index: number) {
    if (!this.hasComments) return;
    const pointer = Number(await this.blocks.get(BigInt((snapshot.firstBlock + index) * 4 + 3)));
    if (!pointer) return;
    const bytes = await this.storage.read(pointer, 24), view = new DataView(bytes.buffer, bytes.byteOffset, 24);
    yield* this.readComments(view.getFloat64(0), view.getFloat64(8), view.getFloat64(16));
  }
  private async *readComments(position: number, size: number, shift: number) {
    if (!this.hasComments) return;
    for (let offset = 0; offset < size; offset += 120) {
      this.signal.throwIfAborted();
      const bytes = await this.storage.read(position + offset, 120), view = new DataView(bytes.buffer, bytes.byteOffset, 120);
      if (!(bytes[90]! & 128)) continue;
      yield {offset: Math.max(0, view.getFloat64(0) + shift), author: {position: view.getFloat64(32), size: view.getFloat64(40)},
        date: {position: view.getFloat64(48), size: view.getFloat64(56)}, paragraphs: {position: view.getFloat64(64), size: view.getFloat64(72)}, contents: {position: view.getFloat64(96), size: view.getFloat64(104)}};
    }
  }
  async *readStyles(position: number, size: number, shift: number) {
    for (let offset = 0; offset < size; offset += 120) {
      this.signal.throwIfAborted();
      const bytes = await this.storage.read(position + offset, 120), view = new DataView(bytes.buffer, bytes.byteOffset, 120);
      if (bytes[90]! & 128) continue;
      const payload = view.getFloat64(56) ? JSON.parse(new TextDecoder().decode(await this.storage.read(view.getFloat64(48), view.getFloat64(56)))) : undefined;
      const image: RetainedImage | undefined = bytes[88] === 3 ? payload : undefined;
      const math: DocxMathBox | undefined = image || bytes[118]! & 2 ? undefined : payload;
      const color = bytes[80] ? new TextDecoder().decode(bytes.subarray(80, 86)) : undefined;
      const underlineColor = view.getUint32(92) ? (view.getUint32(92) - 1).toString(16).padStart(6, "0") : undefined;
      // Citations keep their source size for automatic-script layout and paint rounding.
      const verticalAlign = bytes[88]! & 16 ? "superscript" as const : (bytes[90]! & 64 || bytes[88]! & (32 | 64)) ? undefined : view.getFloat64(64) === 1 ? "superscript" as const : view.getFloat64(64) === -1 ? "subscript" as const : undefined;
      const sourceFontFamily = !(bytes[88]! & 4) && view.getFloat64(104) ? new TextDecoder().decode(await this.storage.read(view.getFloat64(96), view.getFloat64(104))) : undefined;
      const citationSize = bytes[88]! & 16 ? view.getFloat64(72) : undefined;
      const tableSize = bytes[88]! & 32 ? view.getFloat64(72) || 10 : undefined;
      const emphasis = (bytes[118]! >> 4) === 5 ? 0 : (bytes[118]! >> 4) || undefined;
      const tableScript = tableSize === undefined ? undefined : (await import("./docx-font-height.js")).docxScript(tableSize, view.getFloat64(64) === -1 ? "subscript" : "superscript", !!view.getFloat64(16), !!view.getFloat64(24), docxFontFamilies[bytes[89]! - 1] ?? "Helvetica", emphasis);
      const runPosition = bytes[88]! & 64 ? view.getFloat64(64) : undefined;
      const shifted = runPosition === undefined ? undefined : (await import("./docx-font-height.js")).docxPosition(runPosition, view.getFloat64(72), !!view.getFloat64(16), !!view.getFloat64(24), docxFontFamilies[bytes[89]! - 1]);
      yield {odtPageField: bytes[118]! & 2 ? payload.odtPageField as import("./odt-page-field.js").OdtPageField | undefined : undefined, formTextBoundary: bytes[118]! & 2 ? payload.formTextBoundary as "start" | "end" | undefined : undefined, textControl: bytes[118]! & 2 ? payload.textControl as {value: SofficeSnapshot; description?: SofficeSnapshot | undefined} | undefined : undefined, odtControl: bytes[118]! & 2 ? payload.odtControl as import("./retained-blocks.js").RetainedTextControl | undefined : undefined, contentControl: bytes[118]! & 2 ? payload.contentControl as import("./retained-blocks.js").RetainedContentControl | undefined : undefined, checkboxField: bytes[118]! & 2 ? payload.checkboxField as Partial<Record<"name" | "Help" | "Hint", SofficeSnapshot>> | undefined : undefined, checkbox: bytes[118]! & 2 ? payload.checkbox as boolean | undefined : undefined, placeholderField: bytes[118]! & 2 ? payload.placeholderField as {value: SofficeSnapshot; description?: SofficeSnapshot | undefined} | undefined : undefined, placeholder: bytes[118]! & 2 ? payload.placeholder as boolean | undefined : undefined, textBox: bytes[118]! & 2 ? payload.textBox as import("./docx-text-box.js").RetainedTextBox | undefined : undefined, textFrame: bytes[118]! & 2 ? payload.textFrame as {id: number; width: number; height: number} | undefined : undefined, portionStart: bytes[118]! & 2 && typeof payload.portionStart === "number" ? payload.portionStart + shift : undefined, overlineColor: bytes[118]! & 2 ? payload.overlineColor as string | undefined : undefined, automaticTextColor: bytes[118]! & 2 ? payload.automaticTextColor as boolean | undefined : undefined, targetFrame: bytes[118]! & 2 ? payload.targetFrame as SofficeSnapshot | undefined : undefined, tooltip: bytes[118]! & 2 ? payload.tooltip as SofficeSnapshot | undefined : undefined, baselineReset: bytes[118]! & 2 ? payload.baselineReset as boolean | undefined : undefined, characterStyle: bytes[118]! & 2 ? payload.characterStyle as number | undefined : undefined, characterStyleColor: bytes[118]! & 2 ? payload.characterStyleColor as boolean | undefined : undefined, characterStyleSize: bytes[118]! & 2 ? payload.characterStyleSize as boolean | undefined : undefined, characterStyleSizeCs: bytes[118]! & 2 ? payload.characterStyleSizeCs as boolean | undefined : undefined, characterStyleOutline: bytes[118]! & 2 ? payload.characterStyleOutline as boolean | undefined : undefined, characterStyleRotation: bytes[118]! & 2 ? payload.characterStyleRotation as boolean | undefined : undefined, characterStyleVerticalAlign: bytes[118]! & 2 ? payload.characterStyleVerticalAlign as boolean | undefined : undefined, characterStyleEmboss: bytes[118]! & 2 ? payload.characterStyleEmboss as boolean | undefined : undefined, characterStyleShadow: bytes[118]! & 2 ? payload.characterStyleShadow as boolean | undefined : undefined, characterStyleEmphasis: bytes[118]! & 2 ? payload.characterStyleEmphasis as boolean | undefined : undefined, characterStyleSmallCaps: bytes[118]! & 2 ? payload.characterStyleSmallCaps as boolean | undefined : undefined, characterStyleImprint: bytes[118]! & 2 ? payload.characterStyleImprint as boolean | undefined : undefined, characterStyleCaps: bytes[118]! & 2 ? payload.characterStyleCaps as boolean | undefined : undefined, characterStyleShading: bytes[118]! & 2 ? payload.characterStyleShading as boolean | undefined : undefined, characterStyleBorder: bytes[118]! & 2 ? payload.characterStyleBorder as boolean | undefined : undefined, characterStyleStrike: bytes[118]! & 2 ? payload.characterStyleStrike as boolean | undefined : undefined, characterStyleHidden: bytes[118]! & 2 ? payload.characterStyleHidden as boolean | undefined : undefined, characterStyleScale: bytes[118]! & 2 ? payload.characterStyleScale as boolean | undefined : undefined, characterStyleCombine: bytes[118]! & 2 ? payload.characterStyleCombine as boolean | undefined : undefined, characterStyleSpacing: bytes[118]! & 2 ? payload.characterStyleSpacing as boolean | undefined : undefined, characterStyleKerning: bytes[118]! & 2 ? payload.characterStyleKerning as boolean | undefined : undefined, characterStyleItalic: bytes[118]! & 2 ? payload.characterStyleItalic as boolean | undefined : undefined, characterStyleItalicCs: bytes[118]! & 2 ? payload.characterStyleItalicCs as boolean | undefined : undefined, characterStyleBold: bytes[118]! & 2 ? payload.characterStyleBold as boolean | undefined : undefined, characterStyleBoldCs: bytes[118]! & 2 ? payload.characterStyleBoldCs as boolean | undefined : undefined, underlineWordMode: bytes[118]! & 2 ? payload.underlineWordMode as boolean | undefined : undefined, characterStyleUnderlineColor: bytes[118]! & 2 ? payload.characterStyleUnderlineColor as boolean | undefined : undefined, characterStyleUnderline: bytes[118]! & 2 ? payload.characterStyleUnderline as boolean | undefined : undefined, characterStyleFont: bytes[118]! & 2 ? payload.characterStyleFont as boolean | undefined : undefined, characterStyleFontAsian: bytes[118]! & 2 ? payload.characterStyleFontAsian as boolean | undefined : undefined, characterStyleFontCs: bytes[118]! & 2 ? payload.characterStyleFontCs as boolean | undefined : undefined, shadingNone: bytes[118]! & 2 ? payload.shadingNone as boolean | undefined : undefined, characterStyleLanguage: bytes[118]! & 2 ? payload.characterStyleLanguage as boolean | undefined : undefined, characterStyleLanguageAsian: bytes[118]! & 2 ? payload.characterStyleLanguageAsian as boolean | undefined : undefined, characterStyleLanguageComplex: bytes[118]! & 2 ? payload.characterStyleLanguageComplex as boolean | undefined : undefined, language: bytes[118]! & 2 ? payload.language as string | undefined : undefined, languageAsian: bytes[118]! & 2 ? payload.languageAsian as string | undefined : undefined, languageComplex: bytes[118]! & 2 ? payload.languageComplex as string | undefined : undefined, bibliographyIdentifier: bytes[118]! & 2 ? payload.bibliographyIdentifier as SofficeSnapshot | undefined : undefined, documentField: bytes[118]! & 2 ? payload.documentField as import("./docx-body-fields.js").DocxDocumentField | undefined : undefined, hidden: bytes[118]! & 2 ? payload.hidden as boolean | undefined : undefined, customNoteLabel: bytes[118]! & 2 ? payload.customNoteLabel as string | undefined : undefined, endnote: bytes[118]! & 2 ? payload.endnote as NonNullable<Exclude<FootnoteLine, string>["content"]> & {id: number; source?: number} | undefined : undefined, ruby: bytes[118]! & 2 ? payload.ruby as import("./docx-ruby.js").DocxRuby | undefined : undefined, combineBrackets: bytes[118]! & 2 ? payload.combineBrackets as string | undefined : undefined, combine: bytes[119]! & 32 ? true : bytes[118]! & 2 ? payload.combine as boolean | undefined : undefined, rotation: bytes[119]! & 16 ? true : bytes[118]! & 2 ? payload.rotation as boolean | 270 | undefined : undefined, tabShading: bytes[118]! & 2 ? payload.tabShading as string | undefined : undefined, markerAdvance: bytes[119]! & 4 ? bytes[118]! & 2 ? payload.markerAdvance as number : view.getFloat64(48) : undefined, fontFamilyAsian: bytes[118]! & 2 ? payload.fontFamilyAsian as string | undefined : undefined, fontFamilyCs: bytes[118]! & 2 ? payload.fontFamilyCs as string | undefined : undefined, boldCs: bytes[118]! & 2 ? payload.boldCs as boolean | undefined : undefined, italicCs: bytes[118]! & 2 ? payload.italicCs as boolean | undefined : undefined, sizeCs: bytes[118]! & 2 ? payload.sizeCs as number | undefined : undefined, borderNone: bytes[118]! & 2 ? payload.borderNone as boolean | undefined : undefined, border: bytes[118]! & 2 ? payload.border as import("./docx-run-border.js").DocxRunBorder : undefined, shadow: !!(bytes[118]! & 4), imprint: !!(bytes[118]! & 8), emboss: !!(bytes[119]! & 1), footnoteReference: !!(bytes[119]! & 2), noteLabel: !!(bytes[119]! & 8), outline: !!(bytes[118]! & 1), emphasis, horizontalScale: view.getUint16(116) || undefined, characterSpacing: view.getInt32(112) || (bytes[119]! & 64 ? 0 : undefined), position: runPosition, citationSize, escapementSize: tableSize ?? (bytes[88]! & 4 ? view.getFloat64(104) : undefined), baselineRise: shifted?.baselineRise ?? tableScript?.baselineRise ?? (bytes[90]! & 64 ? view.getFloat64(64) : undefined), pageFieldSource: bytes[90]! & 8 ? bytes[118]! & 2 ? payload.pageFieldSource as number : view.getFloat64(48) : bytes[90]! & 4 ? view.getFloat64(96) : undefined, sourceFontFamily, ...(bytes[118]! & 2 && payload.autoKerningAbsent ? {} : {autoKerning: !!(bytes[86]! & 128)}), preserveSpace: !!(bytes[90]! & 2), pageField: (bytes[91]! & 3) === 2 ? "NUMPAGES" as const : (bytes[91]! & 3) === 1 ? "PAGE" as const : false as const, pageFieldFormat: bytes[91]! >> 2 ? (await import("./docx-page-size.js")).docxPageNumberFormats[(bytes[91]! >> 2) - 1] : undefined, start: view.getFloat64(0) + shift, length: view.getFloat64(8), bold: !!view.getFloat64(16), italic: !!view.getFloat64(24), strikeWords: bytes[86]! & 4 ? true : undefined, strike: bytes[118]! & 2 && (payload.strike === "/" || payload.strike === "X") ? payload.strike : (bytes[86]! & 3) === 3 ? "bold" as const : (bytes[86]! & 3) === 2 ? "double" as const : !!(bytes[86]! & 3), fontStrike: !!(bytes[90]! & 32), overlineWords: bytes[86]! & 32 ? true : bytes[86]! & 64 ? false : undefined, overline: bytes[118]! & 2 && (payload.overline === "wave" || payload.overline === "double-wave") ? payload.overline : bytes[118]! & 2 && (payload.overline === "dotted" || payload.overline === "dash" || payload.overline === "long-dash" || payload.overline === "dot-dash" || payload.overline === "dot-dot-dash") ? payload.overline : (bytes[86]! & 24) === 24 ? "bold" as const : bytes[86]! & 16 ? "double" as const : !!(bytes[86]! & 8), underline: bytes[87]! & 127, underlineTab: !!(bytes[88]! & 8), revision: !!(bytes[87]! & 128), underlineOffset: bytes[90]! & 16 ? -13 / 120 : undefined, underlineColor, uri: view.getFloat64(40) ? {position: view.getFloat64(32), size: view.getFloat64(40), ...(bytes[118]! & 2 && payload.noteAnchor ? {anchor: payload.noteAnchor as SofficeSnapshot} : {}), ...(bytes[118]! & 2 && typeof payload.hyperlinkSource === "number" ? {source: payload.hyperlinkSource} : {})} : undefined, math, image, color, highlight: bytes[118]! & 2 && !(bytes[88]! & 1) ? payload.shading : (bytes[88]! & 3) === 2 ? view.getUint32(48).toString(16).padStart(6, "0") : (bytes[88]! & 3) === 1, caps: !!(bytes[119]! & 128), smallCaps: !!(bytes[90]! & 1), turkishCase: !!(bytes[88]! & 128), fontFamily: docxFontFamilies[bytes[89]! - 1], verticalAlign, size: tableScript?.size ?? (view.getFloat64(72) || undefined)};
    }
  }
  async addPageBreak(before = false, column = false): Promise<void> { await this.record(column ? 6 : before ? 5 : 4, 0, 0, 0); }
  async addParagraphBreak(firstBlock: number, column: boolean): Promise<void> {
    // DOCX defers hard breaks until content or paragraph end. A page break
    // wins over a column break; empty runs do not add retained content.
    if (this.count > firstBlock) {
      const key = BigInt((this.count - 1) * 4), previous = await this.blocks.get(key);
      if (previous === 4n || previous === 6n) {
        if (!column && previous === 6n) await this.blocks.set(key, 4n);
        return;
      }
    }
    await this.record(column ? 6 : 4, 0, 0, 0);
  }
  async pageBreak(snapshot: RetainedTextSnapshot, index: number): Promise<"always" | "before" | "column" | undefined> {
    const kind = await this.blocks.get(BigInt((snapshot.firstBlock + index) * 4));
    return kind === 4n ? "always" : kind === 5n ? "before" : kind === 6n ? "column" : undefined;
  }
  async addLine(line: RetainedLine): Promise<void> {
    let markerPosition = 0, markerSize = 0;
    if (line.startMarker || line.endMarker) {
      const markers = new TextEncoder().encode(JSON.stringify({startMarker: line.startMarker, endMarker: line.endMarker}));
      markerPosition = await this.storage.append(markers); markerSize = markers.length;
    }
    const bytes = new Uint8Array(72 + line.dash.length * 8), view = new DataView(bytes.buffer);
    for (const [index, value] of [line.x1, line.y1, line.x2, line.y2, line.width, line.color, line.opacity, markerPosition, markerSize, ...line.dash].entries()) view.setFloat64(index * 8, value);
    await this.record(8, await this.storage.append(bytes), line.dash.length, line.cap);
  }
  async line(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedLine | undefined> {
    const block = (snapshot.firstBlock + index) * 4;
    if (await this.blocks.get(BigInt(block)) !== 8n) return undefined;
    const count = Number(await this.blocks.get(BigInt(block + 2)));
    const bytes = await this.storage.read(Number(await this.blocks.get(BigInt(block + 1))), 72 + count * 8);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const markers: Pick<RetainedLine, "startMarker" | "endMarker"> = view.getFloat64(64)
      ? JSON.parse(new TextDecoder().decode(await this.storage.read(view.getFloat64(56), view.getFloat64(64)))) : {};
    return {x1: view.getFloat64(0), y1: view.getFloat64(8), x2: view.getFloat64(16), y2: view.getFloat64(24), width: view.getFloat64(32), color: view.getFloat64(40), opacity: view.getFloat64(48), cap: Number(await this.blocks.get(BigInt(block + 3))), dash: Array.from({length: count}, (_, at) => view.getFloat64(72 + at * 8)), ...markers};
  }
  async addEllipse(ellipse: RetainedEllipse): Promise<void> {
    const dash = ellipse.stroke?.dash ?? [];
    const bytes = new Uint8Array(64 + ellipse.points.length * 16 + dash.length * 8), view = new DataView(bytes.buffer);
    for (const [index, value] of [ellipse.fill ?? NaN, ellipse.stroke?.color ?? NaN, ellipse.stroke?.width ?? 0, ellipse.opacity, ellipse.stroke?.opacity ?? 1, Number(ellipse.open), ellipse.stroke?.lineJoin ?? 0, ellipse.stroke?.cap ?? 0, ...ellipse.points.flatMap(({x, y}) => [x, y]), ...dash].entries()) view.setFloat64(index * 8, value);
    await this.record(7, await this.storage.append(bytes), dash.length, ellipse.points.length);
  }
  async ellipse(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedEllipse | undefined> {
    const block = (snapshot.firstBlock + index) * 4;
    if (await this.blocks.get(BigInt(block)) !== 7n) return undefined;
    const count = Number(await this.blocks.get(BigInt(block + 2)));
    const pointCount = Number(await this.blocks.get(BigInt(block + 3)));
    const dashOffset = 64 + pointCount * 16;
    const bytes = await this.storage.read(Number(await this.blocks.get(BigInt(block + 1))), dashOffset + count * 8);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const fill = view.getFloat64(0), color = view.getFloat64(8);
    return {open: Boolean(view.getFloat64(40)), points: Array.from({length: pointCount}, (_, at) => ({x: view.getFloat64(64 + at * 16), y: view.getFloat64(72 + at * 16)})),
      fill: Number.isNaN(fill) ? undefined : fill, stroke: Number.isNaN(color) ? undefined : {color, cap: view.getFloat64(56), lineJoin: view.getFloat64(48), width: view.getFloat64(16), opacity: view.getFloat64(32), dash: Array.from({length: count}, (_, at) => view.getFloat64(dashOffset + at * 8))}, opacity: view.getFloat64(24)};
  }
  async addImage(span: SofficeSnapshot & Pick<RetainedImage, "chart" | "name" | "duotone" | "colorReplacement" | "monochromeThreshold" | "brightness" | "contrast" | "colorInversion" | "opacity" | "blue" | "gamma" | "frameBorders" | "frameShadow" | "framePadding" | "drawShadow" | "drawGlow">, width: number, height: number, rotation: number, flipHorizontal = false, flipVertical = false, crop?: RetainedImage["crop"], pagePosition?: RetainedImage["pagePosition"], cellTextOffset?: number, margins?: RetainedImage["margins"], continues = false, alt?: SofficeSnapshot, title?: SofficeSnapshot, description?: SofficeSnapshot, cellParagraph = 0, source = 0, shadow?: RetainedImage["shadow"], softEdgeRadius?: number, glow?: RetainedImage["glow"], border?: RetainedImage["border"], stroke?: RetainedImage["stroke"], colorMode?: RetainedImage["colorMode"]): Promise<void> {
    const pointer = this.storage.allocate(416), bytes = new Uint8Array(416), view = new DataView(bytes.buffer);
    for (const [index, value] of [span.position, span.size, width, height, rotation, ...(crop ?? [0, 0, 0, 0]), pagePosition?.x ?? NaN, pagePosition?.y ?? NaN, margins?.left ?? 0, margins?.top ?? 0, margins?.right ?? 0, margins?.bottom ?? 0, Number(continues), alt?.position ?? 0, alt?.size ?? 0, title?.position ?? 0, title?.size ?? 0, description?.position ?? 0, description?.size ?? 0, cellParagraph, source, shadow?.x ?? 0, shadow?.y ?? 0, shadow?.color ?? NaN, shadow?.opacity ?? 0, shadow?.blur ?? 0, softEdgeRadius ?? NaN, glow?.radius ?? NaN, glow?.color ?? 0, glow?.transparency ?? 0, border?.width ?? NaN, border?.color ?? 0, stroke?.width ?? NaN, stroke?.color ?? 0, stroke?.opacity ?? 100].entries()) view.setFloat64(index * 8, value);
    // Preset names are at most 13 ASCII bytes; keep them in the fixed image record.
    view.setFloat64(320, span.chart?.theme?.position ?? 0);
    view.setFloat64(328, span.chart?.theme?.size ?? 0);
    view.setFloat64(336, span.name?.position ?? 0);
    view.setFloat64(344, span.name?.size ?? 0);
    if (span.colorReplacement || span.duotone || span.monochromeThreshold !== undefined || span.frameBorders || span.frameShadow || span.framePadding || span.drawShadow || span.drawGlow || pagePosition?.contour) {
      const frame = new TextEncoder().encode(JSON.stringify({colorReplacement: span.colorReplacement, duotone: span.duotone, monochromeThreshold: span.monochromeThreshold, frameBorders: span.frameBorders, frameShadow: span.frameShadow, framePadding: span.framePadding, drawShadow: span.drawShadow, drawGlow: span.drawGlow, contour: pagePosition?.contour}));
      view.setFloat64(392, await this.storage.append(frame));
      view.setFloat64(400, frame.length);
    }
    view.setFloat64(368, span.opacity ?? 1);
    view.setFloat64(360, span.contrast ?? NaN);
    view.setFloat64(352, span.brightness ?? NaN);
    view.setFloat64(376, span.blue ?? 0);
    view.setFloat64(384, span.gamma ?? 1);
    view.setFloat64(408, pagePosition?.pageNumber ?? 0);
    bytes[304] = stroke?.preset?.length ?? 0;
    bytes.set(new TextEncoder().encode(stroke?.preset ?? ""), 305);
    await this.storage.write(pointer, bytes);
    await this.images.set(BigInt(this.imageCount * 3), BigInt(pointer));
    await this.images.set(BigInt(this.imageCount * 3 + 1), BigInt((colorMode === "watermark" ? 256 : colorMode === "mono" ? 128 : colorMode === "greyscale" ? 64 : 0) + (span.colorInversion ? 512 : 0) + (pagePosition?.wrapTopAndBottom ? 2048 : 0) + (pagePosition?.wrapBothSides ? 4096 : 0) + (pagePosition?.wrapLeft ? 8192 : 0) + (pagePosition?.wrapRight ? 16384 : 0) + (pagePosition?.wrapDynamic ? 32768 : 0) + (pagePosition?.fullContour ? 65536 : 0) + (pagePosition?.horizontalRelativeFrom === "paragraph" ? 1024 : 0) + (span.chart ? 32 : 0) + Number(flipHorizontal) + 2 * Number(flipVertical) + (pagePosition?.behindText ? 4 : 0) + (pagePosition?.horizontalRelativeFrom === "margin" ? 8 : 0) + (pagePosition?.verticalRelativeFrom === "paragraph" ? 16 : 0)));
    await this.images.set(BigInt(this.imageCount * 3 + 2), BigInt(cellTextOffset ?? 0));
    if (cellTextOffset !== undefined) {
      const key = BigInt(this.cellCount * 2), count = await this.cellImages.get(key + 1n) ?? 0n;
      if (!count) await this.cellImages.set(key, BigInt(this.imageCount));
      await this.cellImages.set(key + 1n, count + 1n);
    } else await this.record(3, this.imageCount, 0, 0);
    this.imageCount++;
  }
  async image(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedImage | undefined> {
    const block = (snapshot.firstBlock + index) * 4;
    if (await this.blocks.get(BigInt(block)) !== 3n) return undefined;
    return this.readImage(Number(await this.blocks.get(BigInt(block + 1))));
  }
  private async readImage(index: number): Promise<RetainedImage & {textOffset: number; paragraph: number; source: number}> {
    const bytes = await this.storage.read(Number(await this.images.get(BigInt(index * 3))), 416), view = new DataView(bytes.buffer, bytes.byteOffset, 416);
    const flags = Number(await this.images.get(BigInt(index * 3 + 1)));
    const {contour, ...frame} = view.getFloat64(400) ? JSON.parse(new TextDecoder().decode(await this.storage.read(view.getFloat64(392), view.getFloat64(400)))) as Pick<RetainedImage, "duotone" | "colorReplacement" | "monochromeThreshold" | "frameBorders" | "frameShadow" | "framePadding" | "drawShadow" | "drawGlow"> & {contour?: NonNullable<RetainedImage["pagePosition"]>["contour"]} : {};
    return {...frame, colorInversion: !!(flags & 512), gamma: view.getFloat64(384), blue: view.getFloat64(376), opacity: view.getFloat64(368), contrast: Number.isNaN(view.getFloat64(360)) ? undefined : view.getFloat64(360), brightness: Number.isNaN(view.getFloat64(352)) ? undefined : view.getFloat64(352), name: view.getFloat64(344) ? {position: view.getFloat64(336), size: view.getFloat64(344)} : undefined, colorMode: flags & 256 ? "watermark" : flags & 128 ? "mono" : flags & 64 ? "greyscale" : undefined, chart: flags & 32 ? {theme: view.getFloat64(328) ? {position: view.getFloat64(320), size: view.getFloat64(328)} : undefined} : undefined, stroke: Number.isNaN(view.getFloat64(280)) ? undefined : {width: view.getFloat64(280), color: view.getFloat64(288), opacity: view.getFloat64(296), preset: bytes[304] ? new TextDecoder().decode(bytes.subarray(305, 305 + bytes[304]!)) as NonNullable<RetainedImage["stroke"]>["preset"] : undefined}, border: Number.isNaN(view.getFloat64(264)) ? undefined : {width: view.getFloat64(264), color: view.getFloat64(272)}, glow: Number.isNaN(view.getFloat64(240)) ? undefined : {radius: view.getFloat64(240), color: view.getFloat64(248), transparency: view.getFloat64(256)}, softEdgeRadius: Number.isNaN(view.getFloat64(232)) ? undefined : view.getFloat64(232), shadow: Number.isNaN(view.getFloat64(208)) ? undefined : {x: view.getFloat64(192), y: view.getFloat64(200), color: view.getFloat64(208), opacity: view.getFloat64(216), blur: view.getFloat64(224)}, source: view.getFloat64(184), paragraph: view.getFloat64(176), description: view.getFloat64(168) ? {position: view.getFloat64(160), size: view.getFloat64(168)} : undefined, title: view.getFloat64(152) ? {position: view.getFloat64(144), size: view.getFloat64(152)} : undefined, alt: view.getFloat64(136) ? {position: view.getFloat64(128), size: view.getFloat64(136)} : undefined, margins: {left: view.getFloat64(88), top: view.getFloat64(96), right: view.getFloat64(104), bottom: view.getFloat64(112)}, continues: !!view.getFloat64(120), textOffset: Number(await this.images.get(BigInt(index * 3 + 2))), pagePosition: Number.isNaN(view.getFloat64(72)) ? undefined : {...(view.getFloat64(408) ? {pageNumber: view.getFloat64(408)} : {}), x: view.getFloat64(72), y: view.getFloat64(80), behindText: !!(flags & 4), wrapTopAndBottom: !!(flags & 2048), wrapBothSides: !!(flags & 4096), wrapLeft: !!(flags & 8192), wrapRight: !!(flags & 16384), wrapDynamic: !!(flags & 32768), ...(contour ? {contour, fullContour: !!(flags & 65536)} : {}), horizontalRelativeFrom: flags & 1024 ? "paragraph" : flags & 8 ? "margin" : "page", verticalRelativeFrom: flags & 16 ? "paragraph" : "page"}, position: view.getFloat64(0), size: view.getFloat64(8), width: view.getFloat64(16), height: view.getFloat64(24), rotation: view.getFloat64(32), flipHorizontal: !!(flags & 1), flipVertical: !!(flags & 2), crop: [view.getFloat64(40), view.getFloat64(48), view.getFloat64(56), view.getFloat64(64)]};
  }
  cellBorderModel?: "separating" | "collapsing" | undefined;
  beginTable(): void { this.tableFirst = this.rowCount; this.columns = 0; }
  async setCellParagraphs(span: SofficeSnapshot): Promise<void> {
    await this.cellParagraphs.set(BigInt(this.cellCount * 2), BigInt(span.position));
    await this.cellParagraphs.set(BigInt(this.cellCount * 2 + 1), BigInt(span.size));
  }
  async cell(span: SofficeSnapshot & {styles?: SofficeSnapshot; trim?: number; alignments?: SofficeSnapshot}, numeric = false, text = !numeric, fill?: string, direction?: "tbRl" | "btLr", layout?: SofficeSnapshot, vertical?: DocxCellVertical, colSpan = 1, borders?: OdpCellBorders, rowSpan = 1, background: string | null = fill ?? null): Promise<void> {
    if (borders) {
      const bytes = new TextEncoder().encode(JSON.stringify(borders));
      await this.cellBorders.set(BigInt(this.cellCount * 2), BigInt(await this.storage.append(bytes)));
      await this.cellBorders.set(BigInt(this.cellCount * 2 + 1), BigInt(bytes.length));
    }
    if (colSpan > 1) await this.cellColSpans.set(BigInt(this.cellCount), BigInt(colSpan));
    if (rowSpan !== 1) await this.cellRowSpans.set(BigInt(this.cellCount), BigInt(rowSpan + 1));
    if (vertical) {
      await this.cellVerticals.set(BigInt(this.cellCount * 6), vertical.alignment === "bottom" ? 3n : vertical.alignment === "center" ? 2n : 1n);
      // Half-twips retain both authored twip margins and eighth-point border widths.
      await this.cellVerticals.set(BigInt(this.cellCount * 6 + 1), BigInt(Math.round(vertical.top * 40)));
      await this.cellVerticals.set(BigInt(this.cellCount * 6 + 2), BigInt(Math.round(vertical.bottom * 20)));
      await this.cellVerticals.set(BigInt(this.cellCount * 6 + 3), BigInt(Math.round((vertical.left ?? 6) * 20)));
      await this.cellVerticals.set(BigInt(this.cellCount * 6 + 4), BigInt(Math.round((vertical.right ?? 6) * 20)));
      await this.cellVerticals.set(BigInt(this.cellCount * 6 + 5), BigInt(Math.round((vertical.paddingTop ?? vertical.top) * 40)));
    }
    if (span.alignments?.size) {
      await this.cellAlignments.set(BigInt(this.cellCount * 2), BigInt(span.alignments.position));
      await this.cellAlignments.set(BigInt(this.cellCount * 2 + 1), BigInt(span.alignments.size));
    }
    if (layout) {
      await this.cellLayouts.set(BigInt(this.cellCount * 2), BigInt(layout.position));
      await this.cellLayouts.set(BigInt(this.cellCount * 2 + 1), BigInt(layout.size));
    }
    await this.cells.set(BigInt(this.cellCount * 8), BigInt(span.position));
    await this.cells.set(BigInt(this.cellCount * 8 + 1), BigInt(span.size));
    await this.cells.set(BigInt(this.cellCount * 8 + 2), numeric ? 1n : text ? 0n : 2n);
    await this.cells.set(BigInt(this.cellCount * 8 + 3), BigInt(span.styles?.position ?? 0));
    await this.cells.set(BigInt(this.cellCount * 8 + 4), BigInt(span.styles?.size ?? 0));
    await this.cells.set(BigInt(this.cellCount * 8 + 5), BigInt(span.trim ?? 0));
    if (fill !== undefined) await this.cells.set(BigInt(this.cellCount * 8 + 6), BigInt(Number.parseInt(fill, 16)) + 1n);
    if (direction) await this.cells.set(BigInt(this.cellCount * 8 + 7), direction === "tbRl" ? 1n : 2n);
    if (background !== null) await this.cellBackgrounds.set(BigInt(this.cellCount), BigInt(Number.parseInt(background, 16)) + 1n);
    this.cellCount++;
  }
  async endRow(count = this.cellCount - this.rowFirst, repeatHeader = false, exactHeight?: number, minimumHeight?: number, sharedTopMargin?: number, bottomMargin?: number): Promise<void> {
    if (!count) return;
    if (sharedTopMargin !== undefined) await this.sharedTopMargins.set(BigInt(this.rowCount), BigInt(Math.round(sharedTopMargin * 1000)));
    if (bottomMargin !== undefined) await this.sharedBottomMargins.set(BigInt(this.rowCount), BigInt(Math.round(bottomMargin * 20)));
    if (minimumHeight) await this.minimumRowHeights.set(BigInt(this.rowCount), BigInt(Math.ceil(minimumHeight * 1000)));
    await this.rows.set(BigInt(this.rowCount * 4), BigInt(this.rowFirst));
    await this.rows.set(BigInt(this.rowCount * 4 + 1), BigInt(count));
    await this.rows.set(BigInt(this.rowCount * 4 + 2), repeatHeader ? 1n : 0n);
    await this.rows.set(BigInt(this.rowCount * 4 + 3), BigInt(exactHeight === undefined ? 0 : exactHeight + 1)); this.rowCount++;
    let columns = count;
    for (let cell = this.rowFirst; cell < this.cellCount; cell++) columns += Number(await this.cellColSpans.get(BigInt(cell)) || 1n) - 1;
    this.columns = Math.max(this.columns, columns); this.rowFirst = this.cellCount;
  }
  async endTable(preserveEmpty = false, rows = this.rowCount - this.tableFirst, columnWidths?: number[], borders?: DocxTableBorders, indent = 0, alignment = 0n, bidiVisual = false, background?: string): Promise<void> {
    if (!preserveEmpty && rows === 0) return;
    if (background !== undefined) await this.fills.set(BigInt(this.count), BigInt(Number.parseInt(background, 16)) + 1n);
    if (this.cellBorderModel) await this.tableBorderModels.set(BigInt(this.count), this.cellBorderModel === "separating" ? 1n : 2n);
    if (bidiVisual) await this.tableBidiVisuals.set(BigInt(this.count), 1n);
    if (alignment) await this.tableAlignments.set(BigInt(this.count), alignment);
    if (indent) {
      const bytes = new Uint8Array(8);
      new DataView(bytes.buffer).setFloat64(0, indent);
      await this.tableIndents.set(BigInt(this.count), BigInt(await this.storage.append(bytes)));
    }
    if (borders) {
      const bytes = new TextEncoder().encode(JSON.stringify(borders)), position = this.storage.allocate(bytes.length);
      await this.storage.write(position, bytes);
      await this.tableBorders.set(BigInt(this.count * 2), BigInt(position));
      await this.tableBorders.set(BigInt(this.count * 2 + 1), BigInt(bytes.length));
    }
    if (columnWidths) {
      if (columnWidths.length !== this.columns) throw new Error("Unsupported DOCX fixed table grid");
      const bytes = new Uint8Array(columnWidths.length * 8), view = new DataView(bytes.buffer);
      columnWidths.forEach((width, index) => view.setFloat64(index * 8, width));
      const position = this.storage.allocate(bytes.length);
      await this.storage.write(position, bytes);
      await this.tableWidths.set(BigInt(this.count), BigInt(position) + 1n);
    }
    if (preserveEmpty || rows > 0) await this.record(2, this.tableFirst, rows, Math.max(1, this.columns));
  }
  async setSectionPageBorders(index: number, borders: DocxPageBorders): Promise<void> {
    const bytes = new TextEncoder().encode(JSON.stringify(borders));
    const position = await this.storage.append(bytes);
    await this.borderSections.set(BigInt(index * 2), BigInt(position));
    await this.borderSections.set(BigInt(index * 2 + 1), BigInt(bytes.length));
  }
  async sectionPageBorders(index: number): Promise<DocxPageBorders | undefined> {
    const size = Number(await this.borderSections.get(BigInt(index * 2 + 1)));
    if (!size) return undefined;
    const position = Number(await this.borderSections.get(BigInt(index * 2)));
    return JSON.parse(new TextDecoder().decode(await this.storage.read(position, size)));
  }
  async setSectionStories(index: number, stories: DocxStories<SofficeSnapshot>): Promise<void> {
    const bytes = new TextEncoder().encode(JSON.stringify(stories)), position = this.storage.allocate(bytes.length);
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      this.signal.throwIfAborted();
      await this.storage.write(position + offset, bytes.subarray(offset, offset + 16384));
    }
    await this.storySections.set(BigInt(index * 2), BigInt(position));
    await this.storySections.set(BigInt(index * 2 + 1), BigInt(bytes.length));
  }
  async sectionStories(index: number): Promise<DocxStories<SofficeSnapshot> | undefined> {
    const size = Number(await this.storySections.get(BigInt(index * 2 + 1)));
    if (!size) return this.stories;
    const position = Number(await this.storySections.get(BigInt(index * 2)));
    const decoder = new TextDecoder();
    let text = "";
    for (let offset = 0; offset < size; offset += 16384) {
      this.signal.throwIfAborted();
      text += decoder.decode(await this.storage.read(position + offset, Math.min(16384, size - offset)), {stream: true});
    }
    return JSON.parse(text + decoder.decode());
  }
  async pageBackgroundAt(snapshot: RetainedTextSnapshot, index: number): Promise<string | undefined> {
    const color = await this.slideBackgrounds.get(BigInt(snapshot.firstBlock + index));
    return color ? Number(color - 1n).toString(16).padStart(6, "0") : this.pageBackground;
  }
  async notesPageSizeAt(snapshot: RetainedTextSnapshot, index: number): Promise<{width: number; height: number} | undefined> {
    const key = (snapshot.firstBlock + index) * 2;
    const width = Number(await this.notesPageSizes.get(BigInt(key))) / 20;
    return width ? {width, height: Number(await this.notesPageSizes.get(BigInt(key + 1))) / 20} : undefined;
  }
  async pageSizeAt(snapshot: RetainedTextSnapshot, index: number): Promise<DocxPageSize> {
    const key = (snapshot.firstBlock + index) * 21;
    // ODT's selected layout retains MM100 precision rather than passing through twips.
    const size: DocxPageSize = {...this.odtPageDimensions ?? {width: Number(await this.pageSizes.get(BigInt(key))) / 20, height: Number(await this.pageSizes.get(BigInt(key + 1))) / 20}};
    if (await this.pageSizes.get(BigInt(key + 2))) {
      const {docxMarginNames} = await import("./docx-page-size.js");
      size.margins = {top: 0, bottom: 0, left: 0, right: 0, header: 0, footer: 0};
      for (const [offset, name] of docxMarginNames.entries()) size.margins[name] = Number(await this.pageSizes.get(BigInt(key + 3 + offset))) / 20;
    }
    size.sectionIndex = Number(await this.pageSizes.get(BigInt(key + 9)));
    const sectionType = await this.pageSizes.get(BigInt(key + 11));
    if (sectionType) size.sectionType = sectionType === 3n ? "continuous" : sectionType === 2n ? "evenPage" : "oddPage";
    const orientation = await this.pageSizes.get(BigInt(key + 10));
    if (orientation) size.orientation = orientation === 2n ? "landscape" : "portrait";
    const pitch = Number(await this.pageSizes.get(BigInt(key + 16)));
    if (pitch) size.lineGrid = {pitch: pitch / 20, lines: Number(await this.pageSizes.get(BigInt(key + 17)))};
    const characterWidth = Number(await this.pageSizes.get(BigInt(key + 19)));
    if (size.lineGrid && characterWidth) size.lineGrid.character = {width: characterWidth / 20, snap: !!await this.pageSizes.get(BigInt(key + 20))};
    const ruby = Number(await this.pageSizes.get(BigInt(key + 18)));
    if (size.lineGrid && ruby) size.lineGrid.ruby = (ruby - 65536) / 20;
    const lineNumberDistance = await this.pageSizes.get(BigInt(key + 12));
    if (lineNumberDistance) {
      const restart = await this.pageSizes.get(BigInt(key + 15));
      size.lineNumbering = {distance: Number(lineNumberDistance - 1n) / 20, interval: Number(await this.pageSizes.get(BigInt(key + 13))), start: Number(await this.pageSizes.get(BigInt(key + 14))), restart: restart === 2n ? "newSection" : restart ? "continuous" : "newPage"};
    }
    return size;
  }
  async pageNumberStartAt(snapshot: RetainedTextSnapshot, index: number): Promise<number | undefined> {
    const value = await this.pageNumberStarts.get(BigInt(snapshot.firstBlock + index));
    return value ? Number(value - 1n) : undefined;
  }
  async pageNumberFormatAt(snapshot: RetainedTextSnapshot, index: number): Promise<string | undefined> {
    const value = await this.pageNumberFormats.get(BigInt(snapshot.firstBlock + index));
    return value ? (await import("./docx-page-size.js")).docxPageNumberFormats[Number(value - 1n)] : undefined;
  }
  private async record(kind: number, first: number, length: number, columns: number): Promise<void> {
    if (this.notesPageSize) {
      await this.notesPageSizes.set(BigInt(this.count * 2), BigInt(Math.round(this.notesPageSize.width * 20)));
      await this.notesPageSizes.set(BigInt(this.count * 2 + 1), BigInt(Math.round(this.notesPageSize.height * 20)));
    }
    if (this.slideBackground !== undefined)
      await this.slideBackgrounds.set(BigInt(this.count), BigInt(parseInt(this.slideBackground, 16)) + 1n);
    if (this.pageNumberFormat !== undefined) {
      const {docxPageNumberFormats} = await import("./docx-page-size.js");
      await this.pageNumberFormats.set(BigInt(this.count), BigInt(Math.max(0, docxPageNumberFormats.indexOf(this.pageNumberFormat))) + 1n);
      this.pageNumberFormat = undefined;
    }
    if (this.pageNumberStart !== undefined) {
      await this.pageNumberStarts.set(BigInt(this.count), BigInt(this.pageNumberStart) + 1n);
      this.pageNumberStart = undefined;
    }
    for (const [offset, value] of [kind, first, length, columns].entries()) await this.blocks.set(BigInt(this.count * 4 + offset), BigInt(value));
    await this.pageSizes.set(BigInt(this.count * 21), BigInt(Math.round(this.pageSize.width * 20)));
    await this.pageSizes.set(BigInt(this.count * 21 + 1), BigInt(Math.round(this.pageSize.height * 20)));
    if (this.pageSize.margins) {
      const {docxMarginNames} = await import("./docx-page-size.js");
      await this.pageSizes.set(BigInt(this.count * 21 + 2), 1n);
      for (const [offset, name] of docxMarginNames.entries())
        await this.pageSizes.set(BigInt(this.count * 21 + 3 + offset), BigInt(Math.round(this.pageSize.margins[name] * 20)));
    }
    await this.pageSizes.set(BigInt(this.count * 21 + 9), BigInt(this.pageSize.sectionIndex ?? 0));
    if (this.pageSize.orientation)
      await this.pageSizes.set(BigInt(this.count * 21 + 10), this.pageSize.orientation === "landscape" ? 2n : 1n);
    if (this.pageSize.sectionType) await this.pageSizes.set(BigInt(this.count * 21 + 11), this.pageSize.sectionType === "continuous" ? 3n : this.pageSize.sectionType === "evenPage" ? 2n : 1n);
    if (this.pageSize.lineGrid) {
      await this.pageSizes.set(BigInt(this.count * 21 + 16), BigInt(Math.round(this.pageSize.lineGrid.pitch * 20)));
      await this.pageSizes.set(BigInt(this.count * 21 + 17), BigInt(this.pageSize.lineGrid.lines));
      if (this.pageSize.lineGrid.character) {
        await this.pageSizes.set(BigInt(this.count * 21 + 19), BigInt(Math.round(this.pageSize.lineGrid.character.width * 20)));
        await this.pageSizes.set(BigInt(this.count * 21 + 20), BigInt(Number(this.pageSize.lineGrid.character.snap)));
      }
      if (this.pageSize.lineGrid.ruby) await this.pageSizes.set(BigInt(this.count * 21 + 18), BigInt(Math.round(this.pageSize.lineGrid.ruby * 20) + 65536));
    }
    if (this.pageSize.lineNumbering) {
      await this.pageSizes.set(BigInt(this.count * 21 + 12), BigInt(Math.round(this.pageSize.lineNumbering.distance * 20)) + 1n);
      await this.pageSizes.set(BigInt(this.count * 21 + 13), BigInt(this.pageSize.lineNumbering.interval));
      await this.pageSizes.set(BigInt(this.count * 21 + 14), BigInt(this.pageSize.lineNumbering.start));
      if (this.pageSize.lineNumbering.restart !== "newPage") await this.pageSizes.set(BigInt(this.count * 21 + 15), this.pageSize.lineNumbering.restart === "newSection" ? 2n : 1n);
    }
    this.count++;
  }
  async isHeading(snapshot: RetainedTextSnapshot, index: number): Promise<boolean> {
    return await this.blocks.get(BigInt((snapshot.firstBlock + index) * 4)) === 1n;
  }
  async table(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedTable | undefined> {
    const block = (snapshot.firstBlock + index) * 4;
    if (await this.blocks.get(BigInt(block)) !== 2n) return undefined;
    const first = Number(await this.blocks.get(BigInt(block + 1))), rows = Number(await this.blocks.get(BigInt(block + 2))), columns = Number(await this.blocks.get(BigInt(block + 3)));
    const minimumRowHeights = this.minimumRowHeights, sharedTopMargins = this.sharedTopMargins;
    const cellRowSpans = this.cellRowSpans, cellBackgrounds = this.cellBackgrounds;
    const rowTable = this.rows, cellTable = this.cells, read = this.read.bind(this), readStyles = this.readStyles.bind(this), readComments = this.readComments.bind(this);
    let headerRows = 0;
    while (headerRows < rows && await rowTable.get(BigInt((first + headerRows) * 4 + 2)) === 1n) {
      this.signal.throwIfAborted(); headerRows++;
    }
    const pointer = await this.tableWidths.get(BigInt(snapshot.firstBlock + index));
    let columnWidths: number[] | undefined;
    if (pointer) {
      const bytes = await this.storage.read(Number(pointer - 1n), columns * 8), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      columnWidths = Array.from({length: columns}, (_, index) => view.getFloat64(index * 8));
    }
    const borderIndex = (snapshot.firstBlock + index) * 2;
    const borderSize = Number(await this.tableBorders.get(BigInt(borderIndex + 1)));
    const borders: DocxTableBorders | undefined = borderSize ? JSON.parse(new TextDecoder().decode(await this.storage.read(Number(await this.tableBorders.get(BigInt(borderIndex))), borderSize))) : undefined;
    const cellImages = this.cellImages, readImage = this.readImage.bind(this);
    const cellColSpans = this.cellColSpans, cellBorders = this.cellBorders;
    const hasCellBorders = !!await cellBorders.get((await rowTable.get(BigInt(first * 4)) ?? 0n) * 2n + 1n);
    const cellAlignments = this.cellAlignments, sharedBottomMargins = this.sharedBottomMargins;
    const cellParagraphs = this.cellParagraphs, defaultTabStop = this.defaultTabStop, doNotExpandShiftReturn = this.doNotExpandShiftReturn;
    const cellLayouts = this.cellLayouts, cellVerticals = this.cellVerticals, storage = this.storage, signal = this.signal;
    const wordLigatures = !!this.bodyTextOriginOffset && this.bodyGlyphOriginOffset === undefined;
    const indentPointer = await this.tableIndents.get(BigInt(snapshot.firstBlock + index));
    const indentBytes = indentPointer === undefined ? undefined : await storage.read(Number(indentPointer), 8);
    const indent = indentBytes ? new DataView(indentBytes.buffer, indentBytes.byteOffset, 8).getFloat64(0) : 0;
    const alignment = await this.tableAlignments.get(BigInt(snapshot.firstBlock + index));
    const borderModel = await this.tableBorderModels.get(BigInt(snapshot.firstBlock + index));
    const background = await this.fills.get(BigInt(snapshot.firstBlock + index));
    return { rows, columns, headerRows, borders, columnWidths, indent, background: background ? (background - 1n).toString(16).padStart(6, "0") : undefined, bidiVisual: await this.tableBidiVisuals.get(BigInt(snapshot.firstBlock + index)) === 1n, cellBorderModel: borderModel === 1n ? "separating" : borderModel === 2n ? "collapsing" : undefined, alignment: alignment === 1n ? "center" : alignment === 2n ? "right" : "left",
      // DOCX picture cells use the flat path but retain Writer's font metrics.
      ...(wordLigatures ? {cellLineMetrics: "writer" as const} : {}),
      ...(hasCellBorders ? {async cellBorders(row: number, column: number): Promise<OdpCellBorders> {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        const size = Number(await cellBorders.get(BigInt(cell * 2 + 1)));
        return size ? JSON.parse(new TextDecoder().decode(await storage.read(Number(await cellBorders.get(BigInt(cell * 2))), size))) : {};
      }} : {}),
      async *alignments(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        const position = Number(await cellAlignments.get(BigInt(cell * 2))), size = Number(await cellAlignments.get(BigInt(cell * 2 + 1)));
        const trim = Number(await cellTable.get(BigInt(cell * 8 + 5)));
        for (let offset = 0; offset < size; offset += 16) {
          signal.throwIfAborted();
          const bytes = await storage.read(position + offset, 16), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
          yield {start: Math.max(0, view.getFloat64(0) - trim), factor: view.getFloat64(8)};
        }
      },
      async *sourceParagraphs(row, column) {
        const {readDocxTabStops} = await import("./retained-docx-paragraph-properties.js");
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        const position = Number(await cellParagraphs.get(BigInt(cell * 2))), size = Number(await cellParagraphs.get(BigInt(cell * 2 + 1)) ?? 0n);
        for (let offset = 0; offset < size; offset += 232) {
          signal.throwIfAborted();
          const bytes = await storage.read(position + offset, 232), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
          const before = view.getFloat64(56), after = view.getFloat64(64);
          const alignment = view.getFloat64(32), line = view.getFloat64(40), rule = view.getFloat64(48);
          const lineSpacing: DocxLineSpacing | undefined = line ? {line, rule: rule === 1 ? "exact" : rule === 2 ? "atLeast" : "auto"} : undefined;
          const fontLength = view.getFloat64(88);
          const sourceFontFamily = fontLength ? new TextDecoder().decode(await storage.read(view.getFloat64(80), fontLength)) : undefined;
          const notes: FootnoteLine<RetainedImage>[] = view.getFloat64(144) ? JSON.parse(new TextDecoder().decode(await storage.read(view.getFloat64(136), view.getFloat64(144)))) : [];
          const list: (RetainedDocxList & {markerStyle: DocxStoryStyle}) | undefined = view.getFloat64(200)
            ? JSON.parse(new TextDecoder().decode(await storage.read(view.getFloat64(192), view.getFloat64(200)))) : undefined;
          const tabStops = await readDocxTabStops(storage, view.getFloat64(128));
          yield {list, tabStops, direction: view.getFloat64(104) ? "rtl" as const : "ltr" as const, leftIndent: view.getFloat64(176), firstLineIndent: view.getFloat64(184), rightIndent: view.getFloat64(168), bookmarks: readBookmarkRanges(storage, signal, {position: view.getFloat64(152), size: view.getFloat64(160)}), notes, size: view.getFloat64(72) || undefined, sourceFontFamily, before: before ? (before - 1) / 20 : undefined, after: after ? (after - 1) / 20 : undefined, lineSpacing, text: read(view.getFloat64(0), view.getFloat64(8)), styles: readStyles(view.getFloat64(16), view.getFloat64(24), 0),
            alignment: alignment === 1 ? "center" as const : alignment === 2 ? "right" as const : alignment === 3 ? "both" as const : "left" as const};
        }
      },
      async *paragraphs(row, column, width) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        const firstRecord = Number(await cellLayouts.get(BigInt(cell * 2))), size = Number(await cellLayouts.get(BigInt(cell * 2 + 1)));
        const flow = new (await import("./docx-cell.js")).DocxCellRows();
        let paragraphIndex = 0;
        let previousContext: bigint | undefined;
        const paragraphPosition = Number(await cellParagraphs.get(BigInt(cell * 2)));
        for (let offset = 0; offset < size; offset += 96) {
          signal.throwIfAborted();
          const bytes = await storage.read(firstRecord + offset, 96), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
          if (view.getFloat64(24) < 0) {
            const kind = -view.getFloat64(24);
            flow.boundary(kind === 1 ? {kind: "row", height: view.getFloat64(0), exact: !!view.getFloat64(8)}
              : kind === 2 ? {kind: "cell", top: view.getFloat64(0), bottom: view.getFloat64(8)}
              : {kind: kind === 3 ? "endCell" : "endRow"});
            previousContext = undefined;
            if (kind === 4) yield {left: 0, top: flow.height, height: 0, continuation: true, text: read(0, 0), styles: readStyles(0, 0, 0)};
            continue;
          }
          const nested = view.getFloat64(56) < 0, sourceParagraph = paragraphIndex++;
          const position = view.getFloat64(16), length = view.getFloat64(24), stylePosition = view.getFloat64(32), styleSize = view.getFloat64(40), trim = view.getFloat64(48);
          if (!view.getFloat64(56)) {
            yield {left: view.getFloat64(0), top: view.getFloat64(8), text: read(position, length), styles: readStyles(stylePosition, styleSize, -trim)};
            continue;
          }
          const [{docxCellTabWidths}, {docxDisplayUppercase}, {docxMathSize}, {docxBidiParagraph}, {docxLigatureParagraph},
            {readDocxTabStops}, {DocxCellLines, docxCellAlignmentOffset}, {docxRunWidth, docxCharacterSpacing}] = await Promise.all([
            import("./docx-cell-tab-widths.js"), import("./docx-small-caps.js"), import("./docx-math.js"),
            import("./docx-bidi.js"), import("./docx-ligatures.js"), import("./retained-docx-paragraph-properties.js"),
            import("./docx-cell-lines.js"), import("./docx-run-size.js")
          ]);
          const left = view.getFloat64(72), right = view.getFloat64(80), available = Math.max(1, nested ? width * -view.getFloat64(56) - 12 : width - left - right);
          const properties = await storage.read(paragraphPosition + sourceParagraph * 232, 232);
          const spacing = new DataView(properties.buffer, properties.byteOffset, properties.length);
          const rule = spacing.getFloat64(48), before = spacing.getFloat64(56), after = spacing.getFloat64(64);
          const context = spacing.getBigUint64(208);
          const nextRecord = offset + 96 < size ? await storage.read(firstRecord + offset + 96 + 24, 8) : undefined;
          const nextParagraph = nextRecord && new DataView(nextRecord.buffer, nextRecord.byteOffset, 8).getFloat64(0) >= 0;
          const nextBytes = nextParagraph ? await storage.read(paragraphPosition + (sourceParagraph + 1) * 232 + 208, 8) : undefined;
          const nextContext = nextBytes ? new DataView(nextBytes.buffer, nextBytes.byteOffset, 8).getBigUint64(0) : undefined;
          const suppressBefore = context % 2n === 1n && previousContext !== undefined && previousContext / 2n === context / 2n;
          const suppressAfter = context % 2n === 1n && nextContext !== undefined && nextContext / 2n === context / 2n;
          flow.top += Math.max(flow.after, !suppressBefore && before ? (before - 1) / 20 : 0);
          // The final paragraph's lower spacing consumes its print area before
          // any lines paint. Keep this separate from baseline and row sizing.
          const minimumCellHeight = offset + 96 === size && after > 1 ? flow.top + (after - 1) / 20 : undefined;
          const bidi = nested ? undefined : await docxBidiParagraph(() => read(position, length), () => readStyles(stylePosition, styleSize, -trim), false, signal, spacing.getFloat64(104) ? "rtl" : "ltr")
            ?? (wordLigatures ? await docxLigatureParagraph(range => read(position + (range?.start ?? 0), Math.max(0, Math.min(range?.length ?? length, length - (range?.start ?? 0)))),
              () => readStyles(stylePosition, styleSize, -trim), false, signal) : undefined);
          const tabStops = await readDocxTabStops(storage, spacing.getFloat64(128));
          const tabWidths = tabStops.some(stop => stop.alignment !== "left") ? docxCellTabWidths(read(position, length), readStyles(stylePosition, styleSize, -trim), signal) : undefined;
          const measuredTabWidths = tabWidths ? new IntegerTable(storage) : undefined;
          const lines = new DocxCellLines(available, {line: spacing.getFloat64(40) || 240, rule: rule === 1 ? "exact" : rule === 2 ? "atLeast" : "auto"}, nested ? undefined : spacing.getFloat64(96), view.getFloat64(88), {ascent: spacing.getFloat64(112), height: spacing.getFloat64(120)}, defaultTabStop, tabStops, nested ? spacing.getFloat64(96) : undefined), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
          const styles = readStyles(stylePosition, styleSize, -trim)[Symbol.asyncIterator]();
          let style = await styles.next(), cursor = 0, lineNumber = 0;
          const points = readDocxCommentPoints(storage, signal, {position: spacing.getFloat64(216), size: spacing.getFloat64(224)}, -trim, length);
          let point = await points.next(), previousLineEnd = -1;
          const line = async (span: ReturnType<import("./docx-cell-lines.js").DocxCellLines["finish"]>, last = false) => {
            const alignment = view.getFloat64(64), shaped = await bidi?.line(span.start, span.end, available - span.left);
            // Only nonfinal Word lines stretch. Scan the retained span without
            // buffering it; tabs own their glue and cannot use whole-line spacing.
            let spaces = 0, hasTab = false;
            if (alignment === 3 && !last && !nested && !shaped && !(span.manualBreak && doNotExpandShiftReturn)) {
              for await (const bytes of read(position + span.start, span.end - span.start)) {
                signal.throwIfAborted();
                for (const byte of bytes) { if (byte === 32) spaces++; else if (byte === 9) hasTab = true; }
              }
            }
            const spaceTwips = spaces && !hasTab
              ? Math.max(0, Math.floor((Math.round((available - span.left) * 20) + 1 - Math.round((Number.isFinite(span.alignmentWidth) ? span.alignmentWidth : span.width) * 20)) / spaces)) : 0;
            const lower = previousLineEnd;
            previousLineEnd = span.end;
            async function* comments() {
              while (!point.done && (last || point.value.offset <= span.end)) {
                const comment = point.value;
                point = await points.next();
                if (comment.offset <= lower) continue;
                const byte = Math.max(span.start, Math.min(span.end, comment.offset));
                let x: number | undefined;
                if (shaped && "segments" in shaped) {
                  for await (const segment of shaped.segments()) if (byte <= segment.end) {
                    x = segment.left + segment.line.anchor(byte); break;
                  }
                } else x = shaped?.anchor(byte);
                yield {...comment, offset: byte - span.start, x};
              }
            }
            return {spaceTwips, comments: comments(), direction: spacing.getFloat64(104) ? "rtl" as const : "ltr" as const, shaped, defaultTabStop, tabStops, tabWidth: async (offset: number) => ({
              width: Number(await measuredTabWidths?.get(BigInt((span.start + offset) * 2)) ?? 0n) / 1_000_000,
              decimal: Number(await measuredTabWidths?.get(BigInt((span.start + offset) * 2 + 1)) ?? 0n) / 1_000_000
            }), tabOffset: span.left, left: 0, continuation: lineNumber++ > 0, inset: nested ? 6 + view.getFloat64(0) * (width - 12) + span.left : left + span.left + (alignment === 1 || alignment === 2 ? docxCellAlignmentOffset(available - span.left, alignment === 1, shaped?.width ?? span.width, shaped ? NaN : span.alignmentWidth) : 0),
              top: flow.top + span.top, height: span.height, minimumCellHeight,
              text: read(position + span.start, span.end - span.start), styles: readStyles(stylePosition, styleSize, -trim - span.start)};
          };
          try {
            for await (const bytes of read(position, length)) {
              signal.throwIfAborted();
              for (const character of decoder.decode(bytes, {stream: true})) {
                while (!style.done && style.value.start + style.value.length <= cursor) style = await styles.next();
                const active = !style.done && style.value.start <= cursor ? style.value : undefined;
                const point = character.codePointAt(0)!, count = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
                const math = active?.math;
                const display = active?.smallCaps && !active.pageField ? docxDisplayUppercase(character, active.turkishCase) : character;
                const paintSize = (active?.size ?? 10) * (display !== character ? 0.8 : 1);
                // Neutral fallback spaces affect width, not the occupied script line band.
                const font = await bidi?.fontAt(cursor);
                const shapedFont = character.trim() ? font : undefined;
                const advance = bidi ? bidi.widthAt(cursor) : math ? math.width * docxMathSize : docxRunWidth(display, paintSize, !!active?.bold, !!active?.italic, active?.fontFamily) * (active?.horizontalScale ?? 100) / 100;
                if (math && advance > available) throw new Error("Unsupported DOCX equation: wider than the table cell");
                const tabWidth = character === "\t" && tabWidths ? (await tabWidths.next()).value : undefined;
                if (tabWidth) {
                  await measuredTabWidths!.set(BigInt(cursor * 2), BigInt(Math.round(tabWidth.width * 1_000_000)));
                  await measuredTabWidths!.set(BigInt(cursor * 2 + 1), BigInt(Math.round(tabWidth.decimal * 1_000_000)));
                }
                for (const span of lines.add(character, count, advance, math ? Math.max(10, (math.ascent + math.descent) * docxMathSize) : shapedFont?.size ?? active?.escapementSize ?? active?.size, !!active?.bold, !!active?.italic, active?.fontFamily, undefined, math ? undefined : active?.position, math || bidi ? 0 : docxCharacterSpacing(active?.characterSpacing, paintSize), math ? 0 : active?.emphasis, math || bidi ? undefined : active?.border, shapedFont?.font, tabWidth?.width, tabWidth?.decimal, active)) yield await line(span);
                cursor += count;
              }
            }
          } finally { await tabWidths?.return(undefined); }
          flow.after = !suppressAfter && after ? (after - 1) / 20 : 0;
          previousContext = context;
          const last = await line(lines.finish(), true);
          // Completed nested paragraph boxes already use the Word twip grid.
          // Avoid promoting floating addition noise to a retained millipoint.
          yield {...last, height: nested ? Math.round((last.top + last.height + flow.after) * 20) / 20 - last.top : last.height + flow.after};
          flow.height = Math.max(flow.height, flow.top + lines.height + flow.after);
          flow.top += lines.paragraphAdvance;
        }
      },
      async *images(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        const firstImage = Number(await cellImages.get(BigInt(cell * 2))), count = Number(await cellImages.get(BigInt(cell * 2 + 1)));
        for (let index = 0; index < count; index++) yield await readImage(firstImage + index);
      },
      async sharedTopMargin(row) {
        const margin = await sharedTopMargins.get(BigInt(first + row));
        return margin === undefined ? undefined : Number(margin) / 1000;
      },
      async minimumRowHeight(row) { return Number(await minimumRowHeights.get(BigInt(first + row)) ?? 0n) / 1000; },
      async exactRowHeight(row) {
        const twips = Number(await rowTable.get(BigInt((first + row) * 4 + 3)));
        return twips === 0 ? undefined : (twips - 1) / 20;
      },
      async colSpan(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        return Number(await cellColSpans.get(BigInt(cell))) || 1;
      },
      async rowSpan(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        const value = await cellRowSpans.get(BigInt(cell));
        return value ? Number(value) - 1 : 1;
      },
      async cells(row) { return Number(await rowTable.get(BigInt((first + row) * 4 + 1))); },
      async sharedBottomMargin(row) {
        const value = await sharedBottomMargins.get(BigInt(first + row));
        return value === undefined ? undefined : Number(value) / 20;
      },
      async vertical(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        const alignment = await cellVerticals.get(BigInt(cell * 6));
        if (!alignment) return undefined;
        return {paddingTop: Number(await cellVerticals.get(BigInt(cell * 6 + 5))) / 40, left: Number(await cellVerticals.get(BigInt(cell * 6 + 3))) / 20, right: Number(await cellVerticals.get(BigInt(cell * 6 + 4))) / 20, top: Number(await cellVerticals.get(BigInt(cell * 6 + 1))) / 40, bottom: Number(await cellVerticals.get(BigInt(cell * 6 + 2))) / 20,
          ...(alignment === 3n ? {alignment: "bottom" as const} : alignment === 2n ? {alignment: "center" as const} : {})};
      },
      async direction(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        const value = await cellTable.get(BigInt(cell * 8 + 7));
        return value === 1n ? "tbRl" : value === 2n ? "btLr" : undefined;
      },
      async cellBackground(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        const value = await cellBackgrounds.get(BigInt(cell));
        return value ? (value - 1n).toString(16).padStart(6, "0") : undefined;
      },
      async fill(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        const value = await cellTable.get(BigInt(cell * 8 + 6));
        return value ? (value - 1n).toString(16).padStart(6, "0") : undefined;
      },
      async isText(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        return await cellTable.get(BigInt(cell * 8 + 2)) === 0n;
      },
      async isNumeric(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        return await cellTable.get(BigInt(cell * 8 + 2)) === 1n;
      },
      async *comments(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        yield* readComments(Number(await cellTable.get(BigInt(cell * 8 + 3))), Number(await cellTable.get(BigInt(cell * 8 + 4))), -Number(await cellTable.get(BigInt(cell * 8 + 5))));
      },
      async *styles(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        yield* readStyles(Number(await cellTable.get(BigInt(cell * 8 + 3))), Number(await cellTable.get(BigInt(cell * 8 + 4))), -Number(await cellTable.get(BigInt(cell * 8 + 5))));
      },
      async *streamCell(row, column) {
        const cell = Number(await rowTable.get(BigInt((first + row) * 4))) + column;
        const position = Number(await cellTable.get(BigInt(cell * 8))), size = Number(await cellTable.get(BigInt(cell * 8 + 1)));
        yield* read(position, size);
      }
    };
  }
  async *streamBlock(snapshot: RetainedTextSnapshot, index: number, range?: { readonly start: number; readonly length: number }): AsyncGenerator<Uint8Array> {
    const block = (snapshot.firstBlock + index) * 4;
    const position = Number(await this.blocks.get(BigInt(block + 1))), size = Number(await this.blocks.get(BigInt(block + 2))), start = range?.start ?? 0;
    yield* this.read(position + start, Math.min(size - start, range?.length ?? Infinity));
  }
  private async *read(position: number, size: number): AsyncGenerator<Uint8Array> {
    for (let offset = 0; offset < size; offset += 16384) {
      this.signal.throwIfAborted();
      yield new Uint8Array(await this.storage.read(position + offset, Math.min(16384, size - offset)));
    }
  }
}
