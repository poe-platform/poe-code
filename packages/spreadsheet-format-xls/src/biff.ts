import { readBiffHyperlink } from "./biff-hyperlinks.js";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { formatA1 } from "@poe-code/spreadsheet-ast";
import { readBiffChart } from "./biff-chart.js";
import { propertyRange } from "./biff-property-range.js";
import { BiffStagedOutput } from "./biff-staged-output.js";
import { createBiffCatalogs } from "./biff-catalogs.js";
import { biffFillPatterns } from "./biff-fill-patterns.js";
import { createBiffCellSource } from "./biff-cell-source.js";
import type { WorkbookSource } from "@poe-code/spreadsheet-engine/codecs/types";
import { createBiffSharedStrings } from "./biff-shared-strings.js";
import { biffRecord, createBiffRecordSelections, type BiffRecords, type BiffRecordSelection } from "./biff-record-storage.js";
import { readBiffRange } from "./biff-range.js";
import { biffExternalNameExpression } from "./biff-external-definitions.js";
import { SsconvertError, type CapabilityContext, type RangeSource } from "@poe-code/spreadsheet-engine/contracts";
import type { Cell, CellValue, Workbook, Range, AxisMetadata, NamedExpression, ImportedValue, UnsupportedRecord, RichTextRun, FormulaGroup, LabelRange } from "@poe-code/spreadsheet-ast";
import { Binary, isCfb, readCfb, readBiffRecords, invalidBiff, type BiffRecord } from "./biff-binary.js";
import { decryptBiffRecords } from "./biff-encryption.js";
import { encryptBiffStream, createBiffEncryptionHeader, biffEncryptionProfiles, type BiffEncryptionProfile } from "./biff-encrypted-write.js";
import { encryptBiffXorStreams } from "./biff-xor-write.js";
import { exportOptionPairs } from "@poe-code/spreadsheet-engine/cli/export-options";
import { excelColumnWidthPoints } from "@poe-code/spreadsheet-engine/codecs/excel-column-width";
import { encodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { readBiffStrings, BiffStrings, BiffStringSource, biffDecode, biffOverrideCodepage } from "./biff-strings.js";
import { translateBiffFormulaSource, biffErrors, type BiffFormulaContext, type BiffExternalName } from "./biff-formulas.js";
import { biffExternalPath, biffLegacyExternalPath } from "./biff-external-path.js";
import { biffFormulaExtrasSource } from "./biff-formula-extras.js";
import { readBiffDataTable } from "./biff-data-tables.js";
import { readBiffLabelRanges } from "./biff-label-ranges.js";
import { BiffNameBindings } from "./biff-name-bindings.js";
import { biffOpcodes } from "./biff-source.js";
import { biffNode as node, biffMetadataOpcodes, readBiffMetadata, readBiffMetadataSource } from "./biff-metadata.js";
import { writeCfbSource } from "./cfb-write-source.js";
import { writeBiffStream } from "./biff-write.js";
import { readBiffProperties, biffPropertyFormats } from "./biff-properties.js";
import { writeBiffProperties } from "./biff-properties-write.js";
import { appendBiffAncillaryStreams, type BiffPropertySource, type BiffPropertyInput } from "./biff-encrypted-properties-write.js";
import type { Codec } from "@poe-code/spreadsheet-engine/codecs/types";

export function createBiffWriter(profile: 7 | 8 | "dsf"): NonNullable<Codec["write"]> {
  const stream = createBiffStreamWriter(profile);
  return async (book, options, context) => {
    const parts: Uint8Array[] = []; let length = 0;
    for await (const part of stream(book, options, context)) { parts.push(part); length += part.length; }
    const bytes = new Uint8Array(length); let at = 0;
    for (const part of parts) { bytes.set(part, at); at += part.length; }
    return bytes;
  };
}

export function createBiffStreamWriter(profile: 7 | 8 | "dsf"): NonNullable<Codec["writeStream"]> {
  return async function* (book, options, context) {
    context.signal.throwIfAborted();
    let encrypted: BiffEncryptionProfile | undefined;
    for (const text of options) for (const [key, value] of exportOptionPairs(text)) if (key === "encryption") {
      encrypted = biffEncryptionProfiles.get(value);
      if (!encrypted || profile !== 8 && encrypted.algorithm !== "xor") throw new SsconvertError("invalid-request", "Invalid Excel BIFF encryption profile");
    }
    const properties = context.createWorkingStorage ? await writeBiffProperties(book, context, true) : await writeBiffProperties(book, context);
    const propertyStreams = new Map<string, Uint8Array>(), handledMetadata = new Set(properties.handledMetadata);
    for (const [name, bytes] of properties.streams) if (bytes instanceof Uint8Array) propertyStreams.set(name, bytes);
    const propertyInputs = new Map<string, BiffPropertyInput>(properties.streams);
    const streams = new Map<string, Uint8Array>();
    const staged = new Map<string, BiffStagedOutput>();
    let propertySource: BiffPropertySource | undefined;
    let failed = false, failure: unknown;
    async function closeOutputs(): Promise<void> {
      const errors: unknown[] = [];
      for (const output of staged.values()) try { await output.close(); } catch (error) { errors.push(error); }
      try { await propertySource?.close(); } catch (error) { errors.push(error); }
      try { await properties.close(); } catch (error) { errors.push(error); }
      if (encrypted) {
        for (const stream of streams.values()) stream.fill(0);
        for (const stream of propertyStreams.values()) stream.fill(0);
      }
      if (errors.length) {
        if (failed) errors.unshift(failure);
        if (errors.length === 1) throw errors[0];
        throw new AggregateError(errors, "BIFF output cleanup failed");
      }
    }
    try {
      if (encrypted?.algorithm === "rc4-cryptoapi" && encrypted.encryptedProperties) {
        if (context.createWorkingStorage) appendBiffAncillaryStreams(book, propertyInputs, handledMetadata, context, true);
        else appendBiffAncillaryStreams(book, propertyStreams, handledMetadata, context);
      }
      const source = handledMetadata.size ? { ...book,
        unsupportedRecords: (book.unsupportedRecords ?? []).filter(record => !handledMetadata.has(record)) } : book;
      if (context.createWorkingStorage) {
        for (const revision of profile === "dsf" ? [7, 8] as const : [profile]) {
          const output = new BiffStagedOutput(context, revision === 8 ? 8224 : 2080);
          staged.set(revision === 7 ? "Book" : "Workbook", output);
          await writeBiffStream(source, revision, profile === "dsf", context, encrypted ? createBiffEncryptionHeader(encrypted, revision) : undefined, output);
          if (revision === 8 && encrypted && encrypted.algorithm !== "xor") {
            propertySource = await encryptBiffStream(output, context, encrypted, propertyInputs, true);
          }
        }
      } else {
        if (profile === 7 || profile === "dsf") streams.set("Book", await writeBiffStream(source, 7, profile === "dsf", context,
          encrypted ? createBiffEncryptionHeader(encrypted, 7) : undefined));
        if (profile === 8 || profile === "dsf") {
          const stream = await writeBiffStream(source, 8, profile === "dsf", context, encrypted ? createBiffEncryptionHeader(encrypted) : undefined);
          streams.set("Workbook", stream);
          if (encrypted && encrypted.algorithm !== "xor") {
            const container = await encryptBiffStream(stream, context, encrypted, propertyStreams);
            if (container) streams.set("encryption", container);
          }
        }
      }
      if (encrypted?.algorithm === "xor") await encryptBiffXorStreams([...staged.values(), ...streams.values()], profile === 7 ? 7 : 8, context);
      if (propertySource || streams.has("encryption")) {
        // POIDocument.writeProperties keeps only an empty document-summary set outside encryption.
        const placeholder = new Uint8Array(56), view = new DataView(placeholder.buffer);
        view.setUint16(0, 0xfffe, true); view.setUint32(24, 1, true); view.setUint32(44, 48, true); view.setUint32(48, 8, true);
        for (let i = 0; i < 16; i++) placeholder[28 + i] = parseInt(biffPropertyFormats.document.slice(i * 2, i * 2 + 2), 16);
        streams.set("\u0005DocumentSummaryInformation", placeholder);
      } else for (const [name, bytes] of propertyStreams) streams.set(name, bytes);
      const ranges = new Map<string, RangeSource>(staged);
      if (propertySource) ranges.set("encryption", propertySource);
      else if (!streams.has("encryption")) for (const [name, value] of propertyInputs) {
        if (!(value instanceof Uint8Array)) ranges.set(name, value);
      }
      for (const [name, bytes] of streams) ranges.set(name, {
        size: bytes.length, async read(at, count) { return bytes.subarray(at, at + count); }
      });
      yield* writeCfbSource(ranges, context);
    } catch (error) { failed = true; failure = error; throw error; }
    finally { await closeOutputs(); }
  };
}

const workbookStreams = ["Workbook", "WORKBOOK", "workbook", "Book", "BOOK", "book"];
const bofOpcodes = new Set([9, 0x209, 0x409, 0x809]);
const formats: Readonly<Record<number, string>> = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 5: "$#,##0_);($#,##0)",
  6: "$#,##0_);[Red]($#,##0)", 7: "$#,##0.00_);($#,##0.00)", 8: "$#,##0.00_);[Red]($#,##0.00)",
  9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??", 14: "m/d/yy",
  15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM",
  20: "h:mm", 21: "h:mm:ss", 22: "m/d/yy h:mm", 37: "#,##0_);(#,##0)", 38: "#,##0_);[Red](#,##0)",
  39: "#,##0.00_);(#,##0.00)", 40: "#,##0.00_);[Red](#,##0.00)", 45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss.0", 48: "##0.0E+0", 49: "@"
};
const defaultPalette = ["000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "800000", "008000", "000080", "808000", "800080", "008080", "C0C0C0", "808080", "9999FF", "993366", "FFFFCC", "CCFFFF",
  "660066", "FF8080", "0066CC", "CCCCFF", "000080", "FF00FF", "FFFF00", "00FFFF", "800080", "800000", "008080", "0000FF",
  "00CCFF", "CCFFFF", "CCFFCC", "FFFF99", "99CCFF", "FF99CC", "CC99FF", "FFCC99", "3366FF", "33CCCC", "99CC00", "FFCC00",
  "FF9900", "FF6600", "666699", "969696", "003366", "339966", "003300", "333300", "993300", "993366", "333399", "333333"];
const ignoredOpcodes = new Set([0xb, 0x20b, 0xd7, 0xff, 0x16, 0x1f, 0x5b, 0x5c, 0xc0, 0xc1, 0xe1, 0xe2,
  0x40, 0x8c, 0x9c, 0xbf, 0xda, 0x160, 0x161, 0x13d, 0x1c0, 0x1c1, 0x1c2, 0x86, 0x87, 0x9b,
  0x80, 0x82, 0x8d, 0x5f, 0x8b, 0x8e, 0x42e, 0x1af, 0xe, 0x293, 0x1b7, 0x1bc]);
type FormulaTokens = Uint8Array | { readonly first: number; readonly offset: number; readonly length: number; readonly opcode: number | undefined };
interface FormulaRecord { readonly index: number; readonly offset: number; }
interface FormulaTail { readonly first: number; readonly offset: number; readonly last: number; }
interface PendingCell { cell: Cell; xf: number; tokens?: FormulaTokens; arrays?: FormulaTail | undefined; revision: number; codepage: number; }
interface PendingExternalName { name: string; sheetIndex: number; tokens: FormulaTokens; arrays?: FormulaTail | undefined; revision: number; codepage: number; supported: boolean; record: FormulaRecord; }
interface LegacyExternalLink { workbook?: string; sheet?: string; addin: boolean; names: PendingExternalName[]; }
interface PendingSheet {
  autoFilterColumns?: number;
  chart: boolean; ordinal: number; id: string; name: string; offset: number; visibility: "visible" | "hidden" | "very-hidden";
  hyperlinks: NonNullable<ReturnType<typeof readBiffHyperlink>>[];
  modernCells?: boolean; cells: PendingCell[]; blanks: Map<number, number>; merges: Range[]; rows: Map<number, AxisMetadata & { hardSize?: boolean }> | ReturnType<ReturnType<typeof createBiffCellSource>["rows"]>; columns: AxisMetadata[] | ReturnType<ReturnType<typeof createBiffCellSource>["columns"]>; labelRanges: LabelRange[];
  unsupportedRecords: UnsupportedRecord[]; view: Record<string, ImportedValue>;
  records: BiffRecord[] | BiffRecordSelection; revision: number; codepage: number;
  legacyExternalSheets: (string | null | undefined)[];
  legacyExternalLinks: Map<number, LegacyExternalLink>;
  groups: { id: string; kind: "shared" | "array" | "table"; range: Range; tokens: FormulaTokens; arrays: FormulaTail | undefined;
    expression?: string; keyRow: number; keyColumn: number }[];
}
interface BoundSheet { offset: number; name: string; visibility: PendingSheet["visibility"]; type: number; }

function revision(record: BiffRecord): number {
  record.data.check(0, 4);
  if (record.opcode !== 0x809) return record.opcode === 9 ? 2 : record.opcode === 0x209 ? 3 : 4;
  const value = record.data.u16(0);
  const versions: Readonly<Record<number, number>> = { 0x600: 8, 0x500: 7, 0x400: 4, 0x300: 3, 0x200: 2, 7: 2, 0: 2 };
  const result = versions[value]; if (!result) invalidBiff("unknown BIFF revision"); return result;
}
function workbookBytes(bytes: Uint8Array, context: CapabilityContext): Uint8Array | undefined {
  if (!isCfb(bytes)) return bytes;
  const streams = readCfb(bytes, context);
  for (const name of workbookStreams) { const stream = streams.get(name); if (stream) return stream; }
  return undefined;
}
export async function probeBiff(bytes: Uint8Array | RangeSource, context: CapabilityContext): Promise<boolean> {
  context.signal.throwIfAborted();
  if (!(bytes instanceof Uint8Array)) return (await readBiffRange(bytes, context, true)).found;
  if (!isCfb(bytes)) return bytes[0] === 9 && (bytes[1]! & 0xf1) === 0;
  try { return workbookBytes(bytes, context) !== undefined; }
  catch (error) { context.signal.throwIfAborted(); if (error instanceof SsconvertError && error.code === "io") return false; throw error; }
}
export async function readBiff(borrowed: Uint8Array | RangeSource, context: CapabilityContext, encoding?: string): Promise<Workbook> {
  context.signal.throwIfAborted();
  let close: (() => Promise<void>) | undefined;
  let streamSize: number, records: BiffRecords, streams: ReadonlyMap<string, Uint8Array> | undefined;
  let propertySources: ReadonlyMap<string, RangeSource> | undefined;
  if (borrowed instanceof Uint8Array) {
    if (borrowed.length > context.limits.inputBytes) throw new SsconvertError("resource-limit", "ssconvert input bytes limit exceeded");
    const bytes = new Uint8Array(borrowed);
    streams = isCfb(bytes) ? readCfb(bytes, context) : undefined;
    const stream = streams ? workbookStreams.map(name => streams!.get(name)).find(value => value !== undefined) : bytes;
    if (!stream) throw new SsconvertError("io", "E No Workbook or Book streams found.");
    records = readBiffRecords(stream, context); streamSize = stream.length;
  } else ({ records, streams, streamSize, close, propertySources } = await readBiffRange(borrowed, context));
  let failed = false, failure: unknown, result: Workbook | undefined;
  try { result = await readBiffContents(records, streamSize, streams, context, encoding, undefined, propertySources); }
  catch (error) { failed = true; failure = error; }
  try { await close?.(); }
  catch (cleanup) { if (failed) throw new AggregateError([failure, cleanup], "BIFF read and cleanup failed"); throw cleanup; }
  if (failed) throw failure;
  return result!;
}
export async function readBiffWorkbookSource(input: RangeSource, context: CapabilityContext, encoding?: string): Promise<WorkbookSource | undefined> {
  if (!context.createWorkingStorage) return undefined;
  const loaded = await readBiffRange(input, context);
  let failure: unknown, failed = false, result: WorkbookSource | undefined;
  try {
    let formulas = false;
    if ("opcode" in loaded.records) for (let index = 0; index < loaded.records.length; index++) {
      const opcode = await loaded.records.opcode(index);
      if (opcode === 6 || opcode === 0x206 || opcode === 0x406) { formulas = true; break; }
    }
    if (!formulas) {
      let closed = false;
      context.own(() => { closed = true; });
      const source = { store: createBiffCellSource(context), readers: new Map<string, () => AsyncIterable<Cell>>(), axes: new Map<string, BiffSourceAxes>() };
      const metadata = await readBiffContents(loaded.records, loaded.streamSize, loaded.streams, context, encoding, source, loaded.propertySources);
      result = { metadata, cells(sheet) {
        context.signal.throwIfAborted();
        const read = source.readers.get(sheet);
        if (!read) throw new SsconvertError("invalid-request", "Unknown BIFF source sheet");
        return read();
      }, async *axes(sheet, kind) {
        context.signal.throwIfAborted();
        if (closed) throw new SsconvertError("invalid-request", "BIFF source is closed");
        const axes = source.axes.get(sheet);
        if (!axes) throw new SsconvertError("invalid-request", "Unknown BIFF source sheet");
        for await (const axis of kind === "rows" ? replayBiffRows(axes.rows, axes.defaultHeight) : axes.columns.values()) {
          context.signal.throwIfAborted();
          if (closed) throw new SsconvertError("invalid-request", "BIFF source is closed");
          yield axis;
        }
      } };
    }
  } catch (error) { failed = true; failure = error; }
  try { await loaded.close(); }
  catch (cleanup) { if (failed) throw new AggregateError([failure, cleanup], "BIFF source and cleanup failed"); throw cleanup; }
  if (failed) throw failure;
  return result;
}
interface BiffSourceAxes {
  rows: Map<number, AxisMetadata & { hardSize?: boolean }> | ReturnType<ReturnType<typeof createBiffCellSource>["rows"]>;
  defaultHeight: number;
  columns: AxisMetadata[] | ReturnType<ReturnType<typeof createBiffCellSource>["columns"]>;
}
async function* replayBiffRows(rows: BiffSourceAxes["rows"], defaultHeight: number): AsyncGenerator<AxisMetadata> {
  for await (const { hardSize, ...row } of rows.values()) {
    if (row.sizePoints !== defaultHeight || row.hidden || row.collapsed || row.outlineLevel || hardSize)
      yield { ...row, style: { gnumeric: node("RowInfo", { HardSize: hardSize ? 1 : 0 }) } };
  }
}
async function readBiffContents(records: BiffRecords, streamSize: number, streams: ReadonlyMap<string, Uint8Array> | undefined, context: CapabilityContext, encoding?: string, source?: { store: ReturnType<typeof createBiffCellSource>; readers: Map<string, () => AsyncIterable<Cell>>; axes: Map<string, BiffSourceAxes> }, propertySources?: ReadonlyMap<string, RangeSource>): Promise<Workbook> {
  const selection = "get" in records ? createBiffRecordSelections(records, context) : undefined;
  const firstRecord = await biffRecord(records, 0);
  if (!firstRecord || !bofOpcodes.has(firstRecord.opcode)) invalidBiff("missing BOF");
  const override = biffOverrideCodepage(encoding);
  let codepage = override ?? 1252, ver = revision(firstRecord), dateSystem: "1900" | "1904" = "1900";
  const decryptedProperties = await decryptBiffRecords(records, ver, context, streams, propertySources);
  // Ctls stores embedded ActiveX controls; the workbook cell model cannot represent them.
  if (streams?.has("Ctls")) await context.diagnostic?.({ code: "biff-activex-loss", severity: "warning",
    message: "Unsupported BIFF ActiveX controls in Ctls stream cannot be preserved" });
  let calculationMode: "automatic" | "manual" = "automatic", maximum = 100, tolerance = 0.001, iterationEnabled = false;
  let automaticLabelLookup = false;
  let cellCount = 0, textBytes = 0, metadataBytes = 0, formulaWork = 0;
  const boundSheets: BoundSheet[] = [], sheets: PendingSheet[] = [], unsupported: UnsupportedRecord[] = [];
  const names: { name: string; flags: number; tokens: FormulaTokens; arrays: FormulaTail | undefined; sheetIndex: number; scopeIsWorksheet: boolean; revision: number; codepage: number; record: FormulaRecord; owner?: PendingSheet }[] = [];
  const legacyExternalSheets: (string | null | undefined)[] = [];
  const legacyExternalLinks = new Map<number, LegacyExternalLink>();
  const supbooks: { kind: "local" | "addin" | "external"; names: PendingExternalName[]; workbook?: string; sheets: string[] }[] = [], externalReferences: { book: number; first: number; last: number }[] = [];
  const externalCaches = new Map<number, Map<number, Map<number, ImportedValue[]>>>();
  let externalCache: { rows: Map<number, ImportedValue[]>; remaining: number } | undefined;
  const cacheNode = (name: string, attributes: Record<string, string> = {}, children: ImportedValue[] = [], text = ""): ImportedValue =>
    ({ name, namespace: "http://schemas.openxmlformats.org/spreadsheetml/2006/main", attributes, children, text });
  const { fonts: fontTable, xfs: xfTable, formats: formatTable } = createBiffCatalogs(context);
  const palette = [...defaultPalette];
  const columnMetrics = async () => {
    const xf = await xfTable.get(0), data = xf && new Binary(Uint8Array.from(xf.bytes));
    const font = data && await fontTable.get(xf!.revision >= 5 ? data.u16(0) : data.u8(0));
    return excelColumnWidthPoints(font?.name ?? "Arial", font?.attributes.Unit ?? 10);
  };
  const sharedStrings: { text: string; richText?: readonly RichTextRun[] }[] = [];
  const storedStrings = "get" in records ? createBiffSharedStrings(context) : undefined;
  const scopes: { type: number; sheet?: PendingSheet; revision: number }[] = [];
  let lastFormula: PendingCell | undefined;
  let groupCount = 0;
  let legacyFormatCount = 0;
  const accountText = (text: string) => {
    textBytes += new TextEncoder().encode(text).length;
    if (textBytes > (context.limits.workbookTextBytes ?? context.limits.inputBytes))
      throw new SsconvertError("resource-limit", "ssconvert BIFF text limit exceeded");
    return text;
  };
  const accountFormulaWork = (amount: number) => {
    context.signal.throwIfAborted();
    formulaWork += amount;
    if (formulaWork > (context.limits.workbookWork ?? context.limits.inputBytes * 8))
      throw new SsconvertError("resource-limit", "ssconvert BIFF formula work limit exceeded");
  };
  const retain = async (record: BiffRecord, target: UnsupportedRecord[], warn = true, extra: Readonly<Record<string, ImportedValue>> = {}) => {
    metadataBytes += record.data.bytes.length * 2;
    if (metadataBytes > (context.limits.workbookTextBytes ?? context.limits.inputBytes * 2))
      throw new SsconvertError("resource-limit", "ssconvert BIFF metadata limit exceeded");
    const kind = biffOpcodes[record.opcode]?.join("/") ?? `opcode-0x${record.opcode.toString(16)}`;
    target.push({ source: "biff", kind, disposition: "retained", data: { opcode: record.opcode, offset: record.offset,
      bytes: Array.from(record.data.bytes, byte => byte.toString(16).padStart(2, "0")).join(""), ...extra } });
    if (warn) await context.diagnostic?.({ code: "biff-loss-warning", severity: "warning",
      message: `BIFF ${kind} retained without semantic interpretation` });
  };
  const addCell = async (sheet: PendingSheet, data: Binary, value: CellValue, extra: Partial<Cell> = {}): Promise<PendingCell> => {
    const row = data.u16(0), column = data.u16(2);
    if (column > 255 || row >= (ver >= 8 ? 65536 : 16384)) invalidBiff("cell outside worksheet");
    if (++cellCount > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert cells limit exceeded");
    const xf = ver === 2 ? data.u8(4) & 63 : data.u16(4);
    if (ver >= 8) sheet.modernCells = true;
    const cell: PendingCell = { cell: { row, column, value, ...extra }, xf, revision: ver, codepage };
    if ((value.kind !== "blank" || extra.cachedResult !== undefined) && !(await sheet.rows.has(row)))
      await sheet.rows.set(row, { index: row, sizePoints: Number(sheet.view.defaultRowHeight ?? 12.75) });
    if (source) await source.store.append(sheet.ordinal, cell);
    else {
      const key = row * 256 + column, previous = sheet.blanks.get(key);
      const position = previous ?? sheet.cells.length;
      if (previous === undefined) sheet.cells.push(cell); else sheet.cells[position] = cell;
      if (value.kind === "blank" && extra.cachedResult === undefined) sheet.blanks.set(key, position);
      else sheet.blanks.delete(key);
    }
    return cell;
  };
  const stringParts = async (index: number, offset: number): Promise<{ parts: Binary[]; next: number }> => {
    const first = (await biffRecord(records, index))!.data, parts = [new Binary(first.slice(offset, first.bytes.length - offset))];
    while ((await biffRecord(records, index + 1))?.opcode === 0x3c) parts.push((await biffRecord(records, ++index))!.data);
    return { parts, next: index };
  };
  const stringCursor = async (index: number, offset: number, encoding = codepage) => {
    let next = index;
    while (("opcode" in records ? await records.opcode(next + 1) : records[next + 1]?.opcode) === 0x3c) {
      context.signal.throwIfAborted(); next++;
    }
    let at = index;
    const cursor = new BiffStringSource(async () => {
      if (at > next) return undefined;
      const first = at === index, data = (await biffRecord(records, at++))!.data;
      return first ? new Binary(data.slice(offset, data.bytes.length - offset)) : data;
    }, context, encoding);
    return { cursor, next };
  };
  const formulaParts = async (index: number, offset: number, length: number) => {
    const tokenFirst = index, tokenOffset = offset;
    let remaining = length, opcode: number | undefined;
    const first = (await biffRecord(records, index))!.data;
    if (length > first.bytes.length - offset) accountFormulaWork(length);
    do {
      context.signal.throwIfAborted();
      const data = index === tokenFirst ? first : (await biffRecord(records, index))!.data;
      data.check(offset, 0);
      const count = Math.min(remaining, data.bytes.length - offset);
      if (opcode === undefined && count) opcode = data.u8(offset);
      remaining -= count; offset += count;
      if (remaining) {
        if (("opcode" in records ? await records.opcode(index + 1) : records[index + 1]?.opcode) !== 0x3c)
          invalidBiff("truncated formula tokens/CONTINUE");
        index++; offset = 0;
      }
    } while (remaining);
    const tailFirst = index;
    while (("opcode" in records ? await records.opcode(index + 1) : records[index + 1]?.opcode) === 0x3c) {
      context.signal.throwIfAborted(); index++;
    }
    return { tokens: { first: tokenFirst, offset: tokenOffset, length, opcode },
      arrays: { first: tailFirst, offset, last: index }, next: index };
  };
  const tokenOpcode = (tokens: FormulaTokens) => tokens instanceof Uint8Array ? tokens[0] : tokens.opcode;
  const tokenBytes = async (tokens: FormulaTokens): Promise<Uint8Array> => {
    if (tokens instanceof Uint8Array) return tokens;
    const bytes = new Uint8Array(tokens.length);
    let at = tokens.first, offset = tokens.offset, written = 0;
    while (written < bytes.length) {
      context.signal.throwIfAborted();
      const record = await biffRecord(records, at++);
      if (!record || at > tokens.first + 1 && record.opcode !== 0x3c) invalidBiff("truncated formula tokens/CONTINUE");
      record.data.check(offset, 0);
      const count = Math.min(bytes.length - written, record.data.bytes.length - offset);
      bytes.set(record.data.slice(offset, count), written); written += count; offset = 0;
    }
    return bytes;
  };
  for (let index = 0; index < records.length; index++) {
    context.signal.throwIfAborted();
    const recordIndex = index;
    const record = (await biffRecord(records, index))!, data = record.data, opcode = record.opcode;
    if (externalCache?.remaining && opcode !== 0x5a) invalidBiff("missing external cache row");
    // SXView defines a PivotTable; SXStreamID registers its separate cache stream.
    if (opcode === 0xb0 || opcode === 0xd5) await context.diagnostic?.({ code: "biff-pivot-loss", severity: "warning",
      message: "Unsupported BIFF pivot definitions and caches cannot be preserved during editable conversion" });
    if (bofOpcodes.has(opcode)) {
      ver = revision(record); const type = data.u16(2);
      if (type === 0x20 && scopes.length) await context.diagnostic?.({ code: "biff-chart-loss", severity: "warning",
        message: "Unsupported BIFF chart: chart content cannot be preserved during conversion" });
      const bound = boundSheets.find(sheet => sheet.offset === record.offset);
      let sheet: PendingSheet | undefined;
      if (type === 0x10 || type === 0x40 || type === 0x20 && !scopes.length) {
        if (sheets.length >= context.limits.sheets) throw new SsconvertError("resource-limit", "ssconvert sheets limit exceeded");
        const name = accountText(bound?.name ?? (sheets.length ? `Worksheet${sheets.length + 1}` : "Worksheet"));
        if (sheets.some(sheet => sheet.name === name)) invalidBiff("duplicate worksheet name");
        sheet = { chart: type === 0x20, ordinal: sheets.length, id: name, name, offset: record.offset, visibility: bound?.visibility ?? "visible", cells: [],
          hyperlinks: [], merges: [], blanks: new Map(), rows: source ? source.store.rows(sheets.length) : new Map(), columns: source ? source.store.columns() : [], labelRanges: [], unsupportedRecords: [], view: { biff: true }, records: selection ? selection() : [], revision: ver, codepage, groups: [], legacyExternalSheets: [], legacyExternalLinks: new Map() }; sheets.push(sheet);
      }
      scopes.push({ type, ...(sheet ? { sheet } : {}), revision: ver }); lastFormula = undefined;
      if (![5, 0x10, 0x40, 0x100].includes(type)) await retain(record, sheet?.unsupportedRecords ?? unsupported);
      continue;
    }
    if (opcode === 10) {
      if (!scopes.length) invalidBiff("EOF without BOF"); scopes.pop();
      ver = scopes[scopes.length - 1]?.revision ?? ver; lastFormula = undefined; continue;
    }
    const scope = scopes[scopes.length - 1]; if (!scope) invalidBiff("record outside BOF/EOF");
    const sheet = scope.sheet;
    if (sheet) {
      if ("append" in sheet.records) await sheet.records.append(index); else sheet.records.push(record);
    }
    if (![5, 0x10, 0x40, 0x100].includes(scope.type)) { await retain(record, unsupported, false); continue; }
    if (opcode === 0x2f) continue;
    if (opcode === 0x42 && scope.type === 5) { codepage = data.u16(0); continue; }
    if (opcode === 0x22) { dateSystem = data.u16(0) ? "1904" : "1900"; continue; }
    if (opcode === 0xd) { calculationMode = data.u16(0) === 0 ? "manual" : "automatic"; continue; }
    if (opcode === 0xc) { maximum = data.u16(0); continue; }
    if (opcode === 0x10) { tolerance = data.f64(0); if (!Number.isFinite(tolerance)) invalidBiff("invalid iteration tolerance"); continue; }
    if (opcode === 0x11) { iterationEnabled = !!data.u16(0); continue; }
    if (opcode === 0x160 && ver === 8 && scope.type === 5) {
      if (data.bytes.length !== 2) invalidBiff("invalid USESELFS length");
      automaticLabelLookup = data.u16(0) !== 0; continue;
    }
    if (opcode === 0x15f && ver === 8 && sheet) {
      const parts = [data];
      while ((await biffRecord(records, index + 1))?.opcode === 0x3c) parts.push((await biffRecord(records, ++index))!.data);
      for (const pair of readBiffLabelRanges(parts, accountFormulaWork)) sheet.labelRanges.push(pair);
      continue;
    }
    if (opcode === 0x85) {
      const start = data.u32(0), visibility = data.u8(4), type = data.u8(5), length = data.u8(6);
      if (visibility > 2 || start >= streamSize) invalidBiff("invalid BOUNDSHEET");
      const cursor = new BiffStrings([new Binary(data.slice(7, data.bytes.length - 7))], context, codepage);
      const name = accountText(ver >= 8 ? cursor.unicode(length).text : cursor.legacy(length));
      boundSheets.push({ offset: start, name, type, visibility: visibility === 0 ? "visible" : visibility === 1 ? "hidden" : "very-hidden" });
      continue;
    }
    if (opcode === 0xfc) {
      const total = data.u32(0), count = data.u32(4); if (count > total || count > context.limits.cells) invalidBiff("invalid SST count");
      if ("get" in records) {
        const stored = records, start = index;
        async function* parts() {
          yield new Binary(data.slice(8, data.bytes.length - 8));
          for (let at = start + 1; await stored.opcode(at) === 0x3c; at++) yield (await stored.get(at))!.data;
        }
        for await (const value of readBiffStrings(parts(), count, context, codepage)) {
          accountText(value.text); await storedStrings!.append(value);
        }
        while (await stored.opcode(index + 1) === 0x3c) index++;
      } else {
        const parts = await stringParts(index, 8); index = parts.next;
        const cursor = new BiffStrings(parts.parts, context, codepage);
        for (let i = 0; i < count; i++) { const value = cursor.unicode(cursor.word()); accountText(value.text); sharedStrings.push(value); }
      }
      continue;
    }
    if ([0x1e, 0x41e].includes(opcode)) {
      const id = ver >= 7 ? data.u16(0) : legacyFormatCount++;
      const offset = ver >= 4 ? 2 : 0, length = ver >= 8 ? data.u16(offset) : data.u8(offset);
      const start = offset + (ver >= 8 ? 2 : 1), parts = await stringCursor(index, start); index = parts.next;
      const cursor = parts.cursor;
      await formatTable.set(id, accountText(ver >= 8 ? (await cursor.unicode(length)).text : await cursor.legacy(length))); continue;
    }
    if ([0xe0, 0x43, 0x243, 0x443].includes(opcode)) {
      // BIFF2-8 style interpretation uses at most the first 20 bytes. Keep short
      // records short so validation still happens at the original lookup point.
      await xfTable.append({ bytes: Array.from(data.bytes.subarray(0, 20)), revision: ver }); continue;
    }
    if ([0x31, 0x231].includes(opcode)) {
      const flags = data.u16(2), modern = ver >= 5, start = modern ? 15 : ver >= 3 ? 7 : 5;
      const length = data.u8(start - 1), cursor = new BiffStrings([new Binary(data.slice(start, data.bytes.length - start))], context, codepage);
      if (fontTable.count === 4) await fontTable.append((await fontTable.get(0))!);
      const charset = modern ? data.u8(12) : 1;
      const fontCodepages: Readonly<Record<number, number>> = { 0: override ?? 1252, 1: 1252, 255: 1252, 77: 10000,
        128: 932, 129: 949, 130: 1361, 134: 936, 136: 950, 161: 1253, 162: 1254, 163: 1258, 177: 1255,
        178: 1256, 186: 1257, 204: 1251, 222: 874, 238: 1250 };
      await fontTable.append({ name: accountText(ver >= 8 ? cursor.unicode(length).text : cursor.legacy(length)),
        color: ver >= 3 ? data.u16(4) : 0x7fff,
        codepage: fontCodepages[charset] ?? 1252,
        attributes: { Unit: data.u16(0) / 20, Bold: modern ? data.u16(6) >= 700 ? 1 : 0 : flags & 1 ? 1 : 0,
          Italic: flags & 2 ? 1 : 0, StrikeThrough: flags & 8 ? 1 : 0,
          Underline: modern ? ({ 1: 1, 2: 2, 33: 3, 34: 4 } as Readonly<Record<number, number>>)[data.u8(10)] ?? 0 : flags & 4 ? 1 : 0,
          Script: modern ? data.u16(8) === 1 ? 1 : data.u16(8) === 2 ? -1 : 0 : 0 } }); continue;
    }
    if (opcode === 0x92) {
      const count = data.u16(0); data.check(2, count * 4); if (count > 56) invalidBiff("invalid palette count");
      for (let i = 0; i < count; i++) palette[i] = Array.from(data.slice(2 + i * 4, 3), byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
      continue;
    }
    if (opcode === 0x1ae) {
      externalCache = undefined;
      data.check(0, 4);
      let kind: "local" | "addin" | "external" = data.bytes.length === 4 && data.u16(2) === 0x401 ? "local" : data.bytes.length === 4 && data.u16(2) === 0x3a01 ? "addin" : "external";
      let workbook: string | undefined;
      const externalSheets: string[] = [];
      if (kind === "external" && ver >= 8) {
        const parts = await stringCursor(index, 4); index = parts.next;
        const cursor = parts.cursor;
        const path = accountText((await cursor.unicode(data.u16(2))).text);
        // Gnumeric also recognizes the one-character NUL VirtualPath as self.
        if (path === "\0") kind = "local";
        else {
          workbook = biffExternalPath(path);
          for (let at = 0; at < data.u16(0); at++) externalSheets.push(accountText((await cursor.unicode(await cursor.word())).text));
        }
      }
      supbooks.push({ kind, names: [], sheets: externalSheets, ...(workbook === undefined ? {} : { workbook }) });
      if (kind !== "addin") await retain(record, unsupported, kind === "external" && workbook === undefined,
        workbook === undefined ? {} : { externalNameDefinitions: {
          workbook: accountText(workbook), sheets: externalSheets.map(accountText), names: []
        } });
      continue;
    }
    if (ver >= 8 && opcode === 0x59) {
      const book = supbooks.at(-1), sheetIndex = data.u16(2), count = data.u16(0);
      if (book?.kind !== "external" || sheetIndex >= book.sheets.length || book.workbook === undefined && count !== 0)
        invalidBiff("external cache without workbook sheet");
      // An unsupported VirtualPath may have an empty cache; retain its SUPBOOK warning
      // without inventing a workbook identity or rejecting unrelated local cells.
      if (book.workbook === undefined) { externalCache = undefined; continue; }
      const remaining = count > 0x7fff ? 0x10000 - count : count;
      let sheets = externalCaches.get(supbooks.length - 1);
      if (!sheets) externalCaches.set(supbooks.length - 1, sheets = new Map());
      let rows = sheets.get(sheetIndex);
      if (!rows) sheets.set(sheetIndex, rows = new Map());
      externalCache = { rows, remaining };
      continue;
    }
    if (ver >= 8 && opcode === 0x5a) {
      if (!externalCache?.remaining) invalidBiff("external cache row without XCT");
      externalCache.remaining--;
      const last = data.u8(0), first = data.u8(1), row = data.u16(2);
      if (first > last) invalidBiff("invalid external cache column range");
      const parts = await stringParts(index, 4); index = parts.next;
      const cursor = new BiffStrings(parts.parts, context, codepage), cells: ImportedValue[] = [];
      for (let column = first; column <= last; column++) {
        accountFormulaWork(1);
        if (++cellCount > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert cells limit exceeded");
        const type = cursor.byte();
        let value: string, cellType: string;
        if (type === 2) { value = accountText(encodeXlsxString(cursor.unicode(cursor.word()).text)); cellType = "str"; }
        else {
          const bytes = new Uint8Array(8);
          for (let i = 0; i < bytes.length; i++) bytes[i] = cursor.byte();
          if (type === 0) continue; // An empty CRN slot is unavailable, not a cached zero.
          if (type === 1) {
            const number = new Binary(bytes).f64(0);
            if (!Number.isFinite(number)) invalidBiff("invalid external cache number");
            value = String(number); cellType = "n";
          } else if (type === 4) {
            if (bytes[0]! > 1) invalidBiff("invalid external cache boolean");
            value = String(bytes[0]); cellType = "b";
          } else if (type === 16 && biffErrors[bytes[0]!]) { value = biffErrors[bytes[0]!]!; cellType = "e"; }
          else invalidBiff("invalid external cache value type");
        }
        cells.push(cacheNode("cell", { r: formatA1(row, column), t: cellType }, [cacheNode("v", {}, [], value)]));
      }
      if (cursor.consumedBytes !== parts.parts.reduce((size, part) => size + part.bytes.length, 0)) invalidBiff("trailing external cache data");
      const previous = externalCache.rows.get(row);
      if (previous) previous.push(...cells); else externalCache.rows.set(row, cells);
      continue;
    }
    if (ver >= 7 && (opcode === 0x23 || opcode === 0x223)) {
      data.check(0, 7);
      const flags = data.u16(0), length = data.u8(6);
      const cursor = new BiffStrings([new Binary(data.slice(7, data.bytes.length - 7))], context, codepage);
      const name = accountText(ver >= 8 ? cursor.unicode(length).text : cursor.legacy(length));
      const end = 7 + cursor.consumedBytes;
      const tokenLength = end + 2 <= data.bytes.length ? data.u16(end) : 0;
      const formula = tokenLength ? await formulaParts(index, end + 2, tokenLength) : { tokens: new Uint8Array(), arrays: undefined, next: index };
      const legacyLink = (sheet?.legacyExternalLinks ?? legacyExternalLinks).get((sheet?.legacyExternalSheets ?? legacyExternalSheets).length - 1);
      const table = ver >= 8 ? supbooks.at(-1)?.names : legacyLink?.names;
      if (!table) invalidBiff("EXTERNNAME without workbook link");
      index = formula.next;
      table.push({ name, sheetIndex: data.u16(2), tokens: formula.tokens, arrays: formula.arrays, revision: ver, codepage, supported: flags === 0, record: { index: recordIndex, offset: record.offset } });
      const addin = ver >= 8 ? supbooks.at(-1)?.kind === "addin" : legacyLink?.addin;
      const externalIdentity = (ver >= 8 ? supbooks.at(-1)?.workbook : legacyLink?.workbook) !== undefined && flags === 0;
      const externalBook = ver >= 8 ? supbooks.at(-1) : undefined, tokens = formula.tokens;
      let definition: ImportedValue | undefined, portableDefinitions: ImportedValue | undefined;
      if (externalBook?.workbook !== undefined && flags === 0 && data.u16(4) === 0 &&
        (tokenOpcode(tokens) === 0x1c && tokens.length === 2 || tokenOpcode(tokens) === 0x3a && tokens.length === 9 || tokenOpcode(tokens) === 0x3b && tokens.length === 13)) {
        const bytes = await tokenBytes(tokens);
        accountFormulaWork(tokens.length + externalBook.sheets.length);
        const scope = data.u16(2) ? externalBook.sheets[data.u16(2) - 1] : undefined;
        if (!data.u16(2) || scope !== undefined) definition = {
          workbook: accountText(externalBook.workbook), name: accountText(name),
          sheets: externalBook.sheets.map(accountText), ...(scope === undefined ? {} : { scope: accountText(scope) }),
          tokens: accountText(Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")) };
        const expression = definition === undefined ? undefined : biffExternalNameExpression(bytes, externalBook.workbook, externalBook.sheets);
        if (expression !== undefined) {
          portableDefinitions = { workbook: accountText(externalBook.workbook), sheets: externalBook.sheets.map(accountText),
            names: [{ name: accountText(name), expression: accountText(expression), ...(scope === undefined ? {} : { sheet: accountText(scope) }) }] };
        }
      }
      if (!addin || flags !== 0) await retain(record, sheet?.unsupportedRecords ?? unsupported, !externalIdentity,
        { ...(definition === undefined ? {} : { externalNameDefinition: definition }), ...(portableDefinitions === undefined ? {} : { externalNameDefinitions: portableDefinitions }) });
      continue;
    }
    if (opcode === 0x17 && ver >= 8) {
      const count = data.u16(0); data.check(2, count * 6);
      for (let i = 0; i < count; i++) externalReferences.push({ book: data.u16(2 + i * 6), first: data.u16(4 + i * 6), last: data.u16(6 + i * 6) });
      continue;
    }
    if (opcode === 0x17 && ver < 8) {
      const length = data.u8(0), kind = data.u8(1);
      const links = sheet?.legacyExternalSheets ?? legacyExternalSheets;
      if (kind === 3) links.push(accountText(biffDecode(data.slice(2, Math.min(length, data.bytes.length - 2)), codepage)));
      else if (kind === 2) links.push(sheet?.name);
      else if (kind === 4) links.push(null);
      else {
        const addin = kind === 0x3a && length === 1 && data.bytes.length === 2;
        const encoded = data.slice(1, length);
        const identity = addin ? undefined : biffLegacyExternalPath(encoded, codepage, accountText);
        (sheet?.legacyExternalLinks ?? legacyExternalLinks).set(links.length, { ...identity, addin, names: [] });
        links.push(undefined);
        if (!addin) await retain(record, sheet?.unsupportedRecords ?? unsupported, identity === undefined);
      }
      continue;
    }
    if (opcode === 0x18 || opcode === 0x218) {
      const flags = data.u16(0), length = data.u8(3), tokenLength = ver === 2 ? data.u8(4) : data.u16(4);
      const start = ver >= 7 ? 14 : ver >= 3 ? 6 : 5;
      // The worksheet scope is explicit in modern NAME headers. Older BIFF7
      // producers (including our earlier exports) only populated EXTERNSHEET.
      const scopeIsWorksheet = ver >= 8 || (ver >= 7 && data.u16(8) !== 0);
      const sheetIndex = scopeIsWorksheet ? data.u16(8) : ver >= 7 ? data.u16(6) : 0;
      const cursor = new BiffStrings([new Binary(data.slice(start, data.bytes.length - start))], context, codepage);
      let name: string;
      if (flags & 0x20 && length) {
        // Built-in ids are characters, including the full Unicode header and suffix.
        const text = ver >= 8 ? cursor.unicode(length).text : String.fromCharCode(cursor.byte()) + cursor.legacy(length - 1);
        const builtin = text.charCodeAt(0) & 255;
        const base = ["Consolidate_Area", "Auto_Open", "Auto_Close", "Extract", "Database", "Criteria",
          "Print_Area", "Print_Titles", "Recorder", "Data_Form", "Auto_Activate", "Auto_Deactivate", "Sheet_Title", "_FilterDatabase"][builtin];
        name = (base ?? `_BIFF_BUILTIN_${builtin}`) + text.slice(1);
      } else name = ver >= 8 ? cursor.unicode(length).text : cursor.legacy(length);
      const formula = await formulaParts(index, start + cursor.consumedBytes, tokenLength); index = formula.next;
      names.push({ name: accountText(name), flags, tokens: formula.tokens, arrays: formula.arrays,
        sheetIndex, scopeIsWorksheet, revision: ver, codepage, record: { index: recordIndex, offset: record.offset }, ...(sheet ? { owner: sheet } : {}) }); continue;
    }
    if (ignoredOpcodes.has(opcode)) continue;
    if (opcode === 0xf) { if (sheet) sheet.view.referenceMode = data.u16(0) ? "A1" : "R1C1"; continue; }
    if (opcode === 0x3d) { data.check(0, 18); continue; }
    if (!sheet && [0x12, 0x13, 0x19].includes(opcode)) {
      if (opcode !== 0x12) data.check(0, 2);
      await retain(record, unsupported, false); continue;
    }
    if (!sheet) { await retain(record, unsupported); continue; }
    if (opcode === 0x9d) {
      sheet.autoFilterColumns = data.u16(0);
      await retain(record, sheet.unsupportedRecords, false); continue;
    }
    if (opcode === 0x1b8 && ver === 8) {
      const link = readBiffHyperlink(data);
      if (link) { accountText(link.target); accountFormulaWork(data.bytes.length); sheet.hyperlinks.push(link); }
      else await retain(record, sheet.unsupportedRecords);
      continue;
    }
    if ([1, 0x201, 2, 3, 0x203, 4, 0x204, 5, 0x205, 0x27e, 0xfd, 0xd6].includes(opcode)) {
      const start = ver === 2 ? 7 : 6;
      if (opcode === 1 || opcode === 0x201) await addCell(sheet, data, { kind: "blank" });
      else if (opcode === 2) await addCell(sheet, data, { kind: "number", value: data.u16(7) });
      else if (opcode === 3 || opcode === 0x203) {
        const value = data.f64(start); if (!Number.isFinite(value)) invalidBiff("nonfinite cell number"); await addCell(sheet, data, { kind: "number", value });
      } else if (opcode === 5 || opcode === 0x205) await addCell(sheet, data, data.u8(start + 1) ?
        { kind: "error", value: biffErrors[data.u8(start)] ?? "#UNKNOWN!" } : { kind: "boolean", value: !!data.u8(start) });
      else if (opcode === 0x27e) await addCell(sheet, data, { kind: "number", value: rk(data.u32(6)) });
      else if (opcode === 0xfd) {
        const string = storedStrings ? await storedStrings.get(data.u32(6)) : sharedStrings[data.u32(6)]; if (!string) invalidBiff("invalid shared string index");
        await addCell(sheet, data, { kind: "string", value: string.text }, string.richText ? { richText: string.richText } : {});
      } else {
        const length = opcode === 4 ? data.u8(7) : data.u16(6);
        const xf = await xfTable.get(ver === 2 ? data.u8(4) & 63 : data.u16(4));
        const xfData = xf && new Binary(Uint8Array.from(xf.bytes));
        const font = xfData ? await fontTable.get(xf!.revision >= 5 ? xfData.u16(0) : xfData.u8(0)) : undefined;
        const parts = await stringCursor(index, 8, font?.codepage ?? codepage); index = parts.next;
        const string = ver >= 8 ? await parts.cursor.unicode(length) : { text: await parts.cursor.legacy(length) };
        // Gnumeric treats a zero-length legacy LABEL as blank; keep its XF metadata.
        const value: CellValue = ver < 8 && opcode !== 0xd6 && length === 0 ? { kind: "blank" } :
          { kind: "string", value: accountText(string.text) };
        await addCell(sheet, data, value, string.richText ? { richText: string.richText } : {});
        if (opcode === 0xd6) await retain(record, sheet.unsupportedRecords);
      }
      lastFormula = undefined; continue;
    }
    if (opcode === 0xbd || opcode === 0xbe) {
      const first = data.u16(2), last = data.u16(data.bytes.length - 2), width = opcode === 0xbd ? 6 : 2;
      if (last < first || last > 255 || data.bytes.length !== 6 + (last - first + 1) * width) invalidBiff("invalid multiple-cell record");
      for (let column = first; column <= last; column++) {
        const fake = new Uint8Array(6), view = new DataView(fake.buffer); view.setUint16(0, data.u16(0), true); view.setUint16(2, column, true);
        view.setUint16(4, data.u16(4 + (column - first) * width), true);
        await addCell(sheet, new Binary(fake), opcode === 0xbd ? { kind: "number", value: rk(data.u32(6 + (column - first) * width)) } : { kind: "blank" });
      } continue;
    }
    if ([6, 0x206, 0x406].includes(opcode)) {
      const start = ver === 2 ? 7 : 6, tokenStart = ver >= 5 ? 22 : ver >= 3 ? 18 : 17;
      const tokenLength = ver === 2 ? data.u8(16) : data.u16(tokenStart - 2);
      let value: CellValue, stringCache = false;
      if (data.u16(start + 6) !== 0xffff) { const number = data.f64(start); if (!Number.isFinite(number)) invalidBiff("nonfinite formula cache"); value = { kind: "number", value: number }; }
      else { const kind = data.u8(start); stringCache = kind === 0; value = kind === 1 ? { kind: "boolean", value: !!data.u8(start + 2) } :
        kind === 2 ? { kind: "error", value: biffErrors[data.u8(start + 2)] ?? "#UNKNOWN!" } : { kind: "blank" }; if (kind > 3) invalidBiff("invalid formula cache tag"); }
      lastFormula = await addCell(sheet, data, value, { cachedResult: value, formulaDirty: !!(data.u16(14) & 3) });
      const formula = await formulaParts(index, tokenStart, tokenLength); index = formula.next;
      lastFormula.tokens = formula.tokens; lastFormula.arrays = formula.arrays;
      const nextOpcode = (await biffRecord(records, index + 1))?.opcode;
      const groupFollows = nextOpcode === 0x4bc || nextOpcode === 0x21 || nextOpcode === 0x221 ||
        nextOpcode === 0x36 || nextOpcode === 0x37 || nextOpcode === 0x236;
      let stringIndex = index + (groupFollows ? 2 : 1);
      if (groupFollows) while ((await biffRecord(records, stringIndex))?.opcode === 0x3c) stringIndex++;
      const stringOpcode = (await biffRecord(records, stringIndex))?.opcode;
      if (stringCache && stringOpcode !== 7 && stringOpcode !== 0x207) {
        const error: CellValue = { kind: "error", value: "MISSING STRING" };
        lastFormula.cell = { ...lastFormula.cell, value: error, cachedResult: error };
        let column = "";
        for (let n = lastFormula.cell.column + 1; n; n = Math.floor((n - 1) / 26))
          column = String.fromCharCode(65 + (n - 1) % 26) + column;
        await context.diagnostic?.({ code: "biff-loss-warning", severity: "warning",
          message: `EXCEL: missing STRING record for ${column}${lastFormula.cell.row + 1}` });
        if (!groupFollows) lastFormula = undefined;
      }
      continue;
    }
    if (opcode === 0x4bc || opcode === 0x21 || opcode === 0x221 || opcode === 0x36 || opcode === 0x37 || opcode === 0x236) {
      const range = { startRow: data.u16(0), endRow: data.u16(2), startColumn: data.u8(4), endColumn: data.u8(5) };
      if (range.endRow < range.startRow || range.endColumn < range.startColumn || !lastFormula) invalidBiff("invalid shared/array formula group");
      if (lastFormula.cell.row < range.startRow || lastFormula.cell.row > range.endRow ||
        lastFormula.cell.column < range.startColumn || lastFormula.cell.column > range.endColumn ||
        range.endRow >= (ver >= 8 ? 65536 : 16384)) invalidBiff("invalid shared/array formula group");
      if (++groupCount > context.limits.operations) throw new SsconvertError("resource-limit", "ssconvert BIFF formula group limit exceeded");
      if (opcode === 0x36 || opcode === 0x37 || opcode === 0x236) {
        if ((ver === 2) !== (opcode !== 0x236) || range.startRow < 1 || range.startColumn < 1 ||
          lastFormula.cell.row !== range.startRow || lastFormula.cell.column !== range.startColumn)
          invalidBiff("invalid data-table anchor or version");
        const expression = readBiffDataTable(data, ver, opcode);
        if (expression === undefined) await retain(record, sheet.unsupportedRecords);
        sheet.groups.push({ id: `biff-${sheet.offset}-${record.offset}`, kind: "table", range,
          tokens: Uint8Array.of(2), arrays: undefined, ...(expression === undefined ? {} : { expression }),
          keyRow: range.startRow, keyColumn: range.startColumn }); continue;
      }
      const kind = opcode === 0x4bc ? "shared" : "array";
      const start = kind === "shared" ? 10 : ver === 2 ? 8 : ver <= 4 ? 10 : 14;
      const formula = await formulaParts(index, start, ver === 2 && kind === "array" ? data.u8(start - 1) : data.u16(start - 2));
      index = formula.next;
      sheet.groups.push({ id: `biff-${sheet.offset}-${record.offset}`, kind, range, tokens: formula.tokens,
        arrays: formula.arrays, keyRow: lastFormula.cell.row, keyColumn: lastFormula.cell.column }); continue;
    }
    if (opcode === 7 || opcode === 0x207) {
      if (!lastFormula) invalidBiff("STRING without FORMULA");
      // Gnumeric accepts historical empty STRING records without a Unicode flag,
      // including records with no length field at all (ms-excel-read.c).
      const length = data.bytes.length === 0 ? 0 : ver === 2 ? data.u8(0) : data.u16(0);
      if (length === 0) {
        const value: CellValue = { kind: "string", value: "" };
        lastFormula.cell = { ...lastFormula.cell, value, cachedResult: value }; lastFormula = undefined; continue;
      }
      const parts = await stringCursor(index, ver === 2 ? 1 : 2); index = parts.next;
      const cursor = parts.cursor;
      const value: CellValue = { kind: "string", value: accountText(ver >= 8 ? (await cursor.unicode(length)).text : await cursor.legacy(length)) };
      lastFormula.cell = { ...lastFormula.cell, value, cachedResult: value }; lastFormula = undefined; continue;
    }
    if (opcode === 0xe5) {
      const count = data.u16(0); data.check(2, count * 8);
      if (count > context.limits.operations - sheet.merges.length) throw new SsconvertError("resource-limit", "ssconvert BIFF merges limit exceeded");
      for (let i = 0; i < count; i++) {
        const at = 2 + i * 8, range = { startRow: data.u16(at), endRow: data.u16(at + 2), startColumn: data.u16(at + 4), endColumn: data.u16(at + 6) };
        if (range.endRow < range.startRow || range.endColumn < range.startColumn || range.endColumn > 255) invalidBiff("invalid merged range");
        sheet.merges.push(range);
      } continue;
    }
    if (opcode === 0x200 || opcode === 0) { data.check(0, opcode === 0 ? 8 : ver >= 8 ? 14 : 10); continue; }
    if (opcode === 0x208 || opcode === 8) {
      data.check(0, opcode === 0x208 ? 16 : 8);
      const flags = opcode === 0x208 ? data.u16(12) : 0, row = data.u16(0), height = data.u16(6);
      const customHeight = height > 0 && !(height & 0x8000);
      if (customHeight || flags & 0x37) {
        const previous = await sheet.rows.get(row) ?? { index: row, sizePoints: Number(sheet.view.defaultRowHeight ?? 12.75) };
        await sheet.rows.set(row, { ...previous, ...(customHeight ? { sizePoints: 0.05 * height, hardSize: !!(flags & 0x40) } : {}),
          ...(flags & 0x20 ? { hidden: true } : {}),
          ...(flags & 0x17 ? { outlineLevel: flags & 7, collapsed: !!(flags & 0x10) } : {}) });
      }
      continue;
    }
    if (opcode === 0x25 || opcode === 0x225) {
      const height = opcode === 0x25 ? data.u16(0) & 0x7fff : data.u16(2);
      if (height > 0) sheet.view.defaultRowHeight = 0.05 * height;
      await retain(record, sheet.unsupportedRecords, false); continue;
    }
    if (opcode === 0x55) {
      // DEFCOLWIDTH excludes the five pixels of margin/grid padding; COLINFO includes them.
      sheet.view.defaultColumnWidth = data.u16(0) * await columnMetrics() + 3.75;
      await retain(record, sheet.unsupportedRecords, false); continue;
    }
    if (opcode === 0x7d) {
      const first = data.u16(0), last = data.u16(2), flags = data.u16(8);
      if (last < first || last > 256) invalidBiff("invalid column range");
      const width = data.u16(4) / 256 * await columnMetrics();
      // COLINFO and XLSX share character units; retain them independently of
      // the screen-pixel geometry used by the BIFF workbook model.
      for (let column = first; column <= Math.min(last, 255); column++) await sheet.columns.push({ index: column,
        ...(width > 4 ? { style: { xlsxWidth: data.u16(4) / 256 } } : {}),
        sizePoints: width <= 0 ? Number(sheet.view.defaultColumnWidth ?? 48) : Math.max(4, width), hidden: width <= 0 || !!(flags & 1), outlineLevel: flags >> 8 & 7, collapsed: !!(flags & 0x1000) }); continue;
    }
    if (opcode === 0x12 || opcode === 0x63 || opcode === 0xdd) { await retain(record, sheet.unsupportedRecords, false); continue; }
    if (opcode === 0x13) { data.check(0, 2); await retain(record, sheet.unsupportedRecords, false); continue; }
    if (opcode === 0x14 || opcode === 0x15) {
      if (!data.bytes.length) continue;
      const length = ver >= 8 ? data.u16(0) : data.u8(0), cursor = new BiffStrings([new Binary(data.slice(ver >= 8 ? 2 : 1, data.bytes.length - (ver >= 8 ? 2 : 1)))], context, codepage);
      const text = accountText(length ? ver >= 8 ? cursor.unicode(length).text : cursor.legacy(length) : "");
      sheet.view[opcode === 0x14 ? "printHeader" : "printFooter"] = text; await retain(record, sheet.unsupportedRecords, false); continue;
    }
    if (opcode >= 0x26 && opcode <= 0x29) {
      const value = data.f64(0); if (!Number.isFinite(value)) invalidBiff("invalid print margin");
      sheet.view[["marginLeft", "marginRight", "marginTop", "marginBottom"][opcode - 0x26]!] = value; await retain(record, sheet.unsupportedRecords, false); continue;
    }
    if (biffMetadataOpcodes.has(opcode)) { await retain(record, sheet.unsupportedRecords, false); continue; }
    await retain(record, sheet.unsupportedRecords);
  }
  if (scopes.length) invalidBiff("missing EOF");
  if (externalCache?.remaining) invalidBiff("missing external cache row");
  for (const [index, sheets] of externalCaches) {
    const book = supbooks[index]!;
    unsupported.push({ source: "biff", kind: "externalLink", disposition: "retained", data: {
      name: "externalLink", children: [cacheNode("externalBook", {}, [cacheNode("sheetDataSet", {},
        [...sheets].map(([sheet, rows]) => cacheNode("sheetData", { sheetId: String(sheet) },
          [...rows].sort(([a], [b]) => a - b).map(([row, cells]) => cacheNode("row", { r: String(row + 1) }, cells)))))])],
      externalNameDefinitions: { workbook: book.workbook!, sheets: book.sheets, names: [] }
    } });
  }
  for (const bound of boundSheets) {
    const target = "atOffset" in records ? await records.atOffset(bound.offset) : records.find(record => record.offset === bound.offset);
    if (!target || !bofOpcodes.has(target.opcode)) invalidBiff("BOUNDSHEET offset is not a BOF");
    if (bound.type === 0 && !sheets.some(sheet => sheet.offset === bound.offset)) invalidBiff("missing declared worksheet");
  }
  sheets.sort((a, b) => {
    const ai = boundSheets.findIndex(sheet => sheet.offset === a.offset), bi = boundSheets.findIndex(sheet => sheet.offset === b.offset);
    return ai < 0 || bi < 0 ? a.offset - b.offset : ai - bi;
  });
  const externalSheets = externalReferences.map(ref => {
    if (supbooks[ref.book]?.kind !== "local") return undefined;
    const first = sheets[ref.first]?.name, last = sheets[ref.last]?.name;
    if (first === undefined || last === undefined) return undefined;
    return ref.first === ref.last ? first : [first, last] as const;
  });
  const externalNameSheets = externalReferences.map(ref => supbooks[ref.book]?.kind !== "local" ? undefined : ref.first >= 0xfffe ? null : sheets[ref.first]?.name);
  const externalWorkbooks = externalReferences.map(ref => {
    const book = supbooks[ref.book], first = book?.sheets[ref.first], last = book?.sheets[ref.last];
    return book?.workbook === undefined || first === undefined || last === undefined ? undefined : { workbook: book.workbook, first, last };
  });
  const deletedExternalSheets = externalReferences.map(ref => supbooks[ref.book]?.kind === "local" && (ref.first === 0xffff || ref.last === 0xffff));
  const unavailableExternalSheets = externalReferences.map(ref => supbooks[ref.book]?.kind === "external");
  const localSheets = sheets.map(sheet => sheet.name);
  const nameSheets = names.map(name => {
    if (!name.sheetIndex) return undefined;
    return (name.scopeIsWorksheet ? sheets[name.sheetIndex - 1]?.name : (name.owner?.legacyExternalSheets ?? legacyExternalSheets)[name.sheetIndex - 1]) ?? undefined;
  });
  const externalNameTables = new Map<PendingExternalName[], readonly (BiffExternalName | undefined)[]>();
  const formulaNames = names.map(name => name.name);
  const nameBindings = new BiffNameBindings(context, sheets);
  // Trailing bytes also hold labels and caches; only decoded PtgArray operands
  // require literal array-string semantics on the resulting expressions.
  const arrayFormulas = new WeakSet<FormulaTokens>();
  const formula = async (tokens: FormulaTokens, arrays: FormulaTail | undefined, revision: number, cp: number, row = 0, column = 0, owner?: PendingSheet, shared = false,
    resolveName = nameBindings.resolve, globalNameDefinition = false) => {
    let at = arrays?.first ?? 0;
    const extras = biffFormulaExtrasSource(async () => {
      if (!arrays || at > arrays.last) return undefined;
      const first = at === arrays.first, data = (await biffRecord(records, at++))!.data;
      return first ? new Binary(data.slice(arrays.offset, data.bytes.length - arrays.offset)) : data;
    }, revision, cp, { ...context,
      limits: { ...context.limits, workbookTextBytes: (context.limits.workbookTextBytes ?? context.limits.inputBytes) - textBytes }
    }, accountFormulaWork);
    return translateBiffFormulaSource(await tokenBytes(tokens), {
    revision, codepage: cp, row, column, accountWork: accountFormulaWork, ...extras,
    async readArray() {
      const value = await extras.readArray();
      arrayFormulas.add(tokens);
      return value;
    }, names: formulaNames, resolveName, externalSheets: revision >= 8 ? externalSheets : owner?.legacyExternalSheets ?? legacyExternalSheets,
    ...(owner ? { currentSheet: owner.name } : {}), shared, globalNameDefinition, localSheets, nameSheets, deletedExternalSheets, unavailableExternalSheets, externalNameSheets,
    externalWorkbooks: revision >= 8 ? externalWorkbooks : legacyWorkbookBindings.get(owner)!,
    externalNames: revision >= 8 ? modernExternalNames : legacyNameBindings.get(owner)!,
    limit: context.limits.workbookWork ?? context.limits.inputBytes * 8 });
  };
  const externalTables = [
    ...supbooks.filter(book => book.kind !== "local").map(book => book.names),
    ...[legacyExternalLinks, ...sheets.map(sheet => sheet.legacyExternalLinks)].flatMap(links =>
      [...links.values()].filter(link => link.addin).map(link => link.names))
  ];
  const globals = new Map(names.filter(name => name.sheetIndex === 0).map(name => [name.name, name]));
  const externalBooks = new Map(supbooks.filter(book => book.kind === "external").map(book => [book.names, book]));
  for (const table of externalTables) {
    const entries: (BiffExternalName | undefined)[] = [];
    const externalBook = externalBooks.get(table);
    for (const name of table) {
      if (!name.supported) { entries.push({ name: name.name }); continue; }
      if (externalBook) {
        if (externalBook.workbook === undefined) { entries.push({ name: name.name }); continue; }
        const sheet = name.sheetIndex ? externalBook.sheets[name.sheetIndex - 1] : undefined;
        entries.push(name.sheetIndex && sheet === undefined ? undefined : { name: name.name, workbook: externalBook.workbook, ...(sheet === undefined ? {} : { sheet }) });
        continue;
      }
      const global = globals.get(name.name);
      if (global && global.record.offset < name.record.offset) {
        const placeholder = global.tokens.length === 0 || global.tokens.length === 2 && tokenOpcode(global.tokens) === 0x1c && (await tokenBytes(global.tokens))[1] === 29;
        if (!placeholder) { entries.push(undefined); continue; }
        // Native EXTERNNAME reuses an existing linked #NAME placeholder. Its
        // expression changes, while all indexed references keep the same object.
        global.tokens = name.tokens; global.arrays = name.arrays; global.revision = name.revision; global.codepage = name.codepage;
        entries.push({ name: name.name, expression: "=[]" + name.name });
      } else {
        // An unlinked expression is inactive (expr_name_is_active). The symbol
        // is still valid for custom-function255, but value lookup yields #REF!.
        entries.push({ name: name.name, expression: "=#REF!" });
      }
    }
    externalNameTables.set(table, entries);
  }
  const modernExternalNames = externalReferences.map(ref => {
    const book = supbooks[ref.book];
    return book ? externalNameTables.get(book.names) : undefined;
  });
  const legacyNameBindings = new Map<PendingSheet | undefined, NonNullable<BiffFormulaContext["externalNames"]>>();
  const legacyWorkbookBindings = new Map<PendingSheet | undefined, NonNullable<BiffFormulaContext["externalWorkbooks"]>>();
  for (const owner of [undefined, ...sheets]) {
    const links = owner?.legacyExternalLinks ?? legacyExternalLinks;
    const scopes = owner?.legacyExternalSheets ?? legacyExternalSheets;
    legacyWorkbookBindings.set(owner, scopes.map((_, at) => {
      const link = links.get(at);
      return link?.workbook !== undefined && link.sheet !== undefined ? { workbook: link.workbook, first: link.sheet, last: link.sheet } : undefined;
    }));
    legacyNameBindings.set(owner, scopes.map((_, at) => {
      const link = links.get(at);
      if (!link) return undefined;
      if (link.addin) return externalNameTables.get(link.names);
      return link.names.map(name => {
        if (!name.supported || link.workbook === undefined || link.sheet !== undefined) return { name: name.name };
        const scoped = name.sheetIndex ? links.get(name.sheetIndex - 1) : undefined;
        if (name.sheetIndex && (name.sheetIndex > at || scoped?.workbook !== link.workbook || scoped?.sheet === undefined)) return undefined;
        return { name: name.name, workbook: link.workbook, ...(scoped?.sheet === undefined ? {} : { sheet: scoped.sheet }) };
      });
    }));
  }
  const materializedNames: NamedExpression[] = [];
  for (const [at, name] of names.entries()) {
    if (name.sheetIndex && nameSheets[at] === undefined) invalidBiff("invalid name sheet scope");
    try {
      await nameBindings.defineAsync(at + 1, name.name, nameSheets[at], async resolve => name.tokens.length ?
        formula(name.tokens, name.arrays, name.revision, name.codepage, 0, 0, name.owner, false, resolve, !name.sheetIndex) : "=#NAME?");
    }
    catch (error) {
      if (!(error instanceof SsconvertError) || error.code !== "unsupported-feature") throw error;
      await retain((await biffRecord(records, name.record.index))!, unsupported, false);
      unsupported.push({ source: "biff", kind: "untranslated-name", disposition: "retained", data: { name: name.name } });
      await context.diagnostic?.({ code: "biff-loss-warning", severity: "warning", message: error.message });
    }
  }
  const finalizedNames = nameBindings.finish();
  // Implicit sheet names also shadow global names when rendering indexed references.
  for (const name of finalizedNames.defaults) {
    formulaNames.push(name.name);
    nameSheets.push(name.sheet);
  }
  for (const index of finalizedNames.indices) {
    const at = index - 1;
    const name = names[at]!;
    const expression = accountText(await nameBindings.expressionAsync(at + 1));
    materializedNames.push({ name: name.name, expression,
      ...(arrayFormulas.has(name.tokens) ? { arrayStringLiterals: true } : {}),
      ...(name.sheetIndex ? { sheet: nameSheets[at] ?? invalidBiff("invalid name sheet scope") } : {}) });
    const filterSheet = name.flags & 0x20 && name.name === "_FilterDatabase" ? sheets.find(sheet => sheet.id === nameSheets[at]) : undefined;
    if (filterSheet?.autoFilterColumns) {
      const parsed = parseExpression(expression, { position: { sheet: filterSheet.name, row: 0, column: 0 },
        maximumDepth: context.limits.formulaDepth, maximumLength: context.limits.inputBytes, signal: context.signal,
        onWork: () => accountFormulaWork(1) });
      const range = parsed.ok ? parsed.document.root : undefined;
      if (range?.kind === "reference") {
        const first = range.first, last = range.last ?? first;
        if ([first, last].every(end => !end.workbook && (end.sheet === undefined || end.sheet === filterSheet.name)) &&
          first.row && first.column && last.row && last.column &&
          last.column.value - first.column.value + 1 === filterSheet.autoFilterColumns && last.row.value >= first.row.value) {
          const area = `${formatA1(first.row.value, first.column.value)}:${formatA1(last.row.value, last.column.value)}`;
          filterSheet.unsupportedRecords.push({ source: "Gnumeric_XmlIO:sax", kind: "Filters", disposition: "retained",
            data: node("Filters", {}, "", [node("Filter", { Area: area })]) });
        }
      }
    }
  }
  for (const name of finalizedNames.defaults) {
    accountText(name.name); accountText(name.expression);
    materializedNames.push(name);
  }
  const color = (index: number): string => {
    const rgb = index === 0x7fff || index === 64 ? "000000" : index === 65 ? "FFFFFF" :
      index < 8 ? defaultPalette[index] ?? "000000" : palette[index - 8] ?? "000000";
    return [0, 2, 4].map(at => { const byte = rgb.slice(at, at + 2); return byte === "00" ? "0" : (byte + byte).toUpperCase(); }).join(":");
  };
  const style = async (index: number): Promise<{ format?: string; style?: Readonly<Record<string, ImportedValue>> }> => {
    const xf = await xfTable.get(index); if (!xf) return {};
    const data = new Binary(Uint8Array.from(xf.bytes));
    const legacy = xf.revision < 5;
    data.check(0, legacy ? xf.revision >= 3 ? 12 : 4 : xf.revision >= 8 ? 20 : 16);
    const font = await fontTable.get(legacy ? data.u8(0) : data.u16(0));
    const formatId = legacy ? xf.revision >= 3 ? data.u8(1) : data.u8(2) & 63 : data.u16(2);
    const format = await formatTable.get(formatId) ?? formats[formatId] ?? "General";
    const flags = legacy ? xf.revision >= 3 ? data.u8(2) : data.u8(1) >> 6 : data.u16(4), alignment = data.u8(legacy ? xf.revision >= 3 ? 4 : 3 : 6);
    const attrs: Record<string, ImportedValue> = { Locked: flags & 1 ? 1 : 0, Hidden: flags & 2 ? 1 : 0, WrapText: alignment & 8 ? 1 : 0,
      HAlign: ["GNM_HALIGN_GENERAL", "GNM_HALIGN_LEFT", "GNM_HALIGN_CENTER", "GNM_HALIGN_RIGHT", "GNM_HALIGN_FILL", "GNM_HALIGN_JUSTIFY", "GNM_HALIGN_CENTER_ACROSS_SELECTION", "GNM_HALIGN_DISTRIBUTED"][alignment & 7]!,
      VAlign: ["GNM_VALIGN_TOP", "GNM_VALIGN_CENTER", "GNM_VALIGN_BOTTOM", "GNM_VALIGN_JUSTIFY", "GNM_VALIGN_DISTRIBUTED"][alignment >> 4 & 7] ?? "GNM_VALIGN_BOTTOM",
      Fore: color(font?.color ?? 0x7fff) };
    if (xf.revision >= 8) {
      const rotation = data.u8(7), text = data.u8(8), fill = data.u16(18);
      attrs.Rotation = rotation === 255 ? -1 : rotation > 90 ? 450 - rotation : rotation;
      attrs.Indent = text & 15; attrs.ShrinkToFit = text & 16 ? 1 : 0;
      attrs.PatternColor = color(fill & 127); attrs.Back = color(fill >> 7 & 127); attrs.Shade = data.u32(14) >>> 26;
    } else if (xf.revision >= 5) {
      const fill = data.u16(8), packed = data.u16(10);
      attrs.PatternColor = color(fill & 127); attrs.Back = color(fill >> 7 & 127); attrs.Shade = packed & 63;
      attrs.Rotation = [0, -1, 90, 270][data.u8(7) & 3]!;
    } else if (xf.revision >= 3) {
      const fill = data.u16(6);
      const remap = (id: number) => id >= 24 ? id + 40 : id;
      attrs.PatternColor = color(remap(fill >> 6 & 31)); attrs.Back = color(remap(fill >> 11 & 31)); attrs.Shade = fill & 63;
      attrs.VAlign = xf.revision >= 4 ? ["GNM_VALIGN_TOP", "GNM_VALIGN_CENTER", "GNM_VALIGN_BOTTOM"][alignment >> 4 & 3] ?? "GNM_VALIGN_BOTTOM" : "GNM_VALIGN_BOTTOM";
    }
    if (typeof attrs.Shade === "number") attrs.Shade = biffFillPatterns[attrs.Shade] ?? attrs.Shade;
    // Solid fills reverse the XF foreground/background interpretation.
    if (attrs.Shade === 1) [attrs.Back, attrs.PatternColor] = [attrs.PatternColor!, attrs.Back!];
    const borders: ImportedValue[] = [];
    if (xf.revision >= 8) {
      const edges = data.u16(10), sideColors = data.u16(12), rest = data.u32(14);
      for (const [name, shift, index] of [["Left", 0, sideColors & 127], ["Right", 4, sideColors >> 7 & 127],
        ["Top", 8, rest & 127], ["Bottom", 12, rest >>> 7 & 127]] as const) {
        const Style = edges >> shift & 15; if (Style) borders.push(node(name, { Style, Color: color(index) }));
      }
      const diagonal = rest >>> 21 & 15;
      if (diagonal && sideColors & 0x4000) borders.push(node("Diagonal", { Style: diagonal, Color: color(rest >>> 14 & 127) }));
      if (diagonal && sideColors & 0x8000) borders.push(node("RevDiagonal", { Style: diagonal, Color: color(rest >>> 14 & 127) }));
    } else if (xf.revision >= 5) {
      const bottom = data.u16(10), edges = data.u16(12), sideColors = data.u16(14);
      for (const [name, Style, index] of [["Bottom", bottom >> 6 & 7, bottom >> 9 & 127], ["Top", edges & 7, edges >> 9 & 127],
        ["Left", edges >> 3 & 7, sideColors & 127], ["Right", edges >> 6 & 7, sideColors >> 7 & 127]] as const)
        if (Style) borders.push(node(name, { Style, Color: color(index) }));
    }
    return { format, style: { biff: { xf: index, revision: xf.revision }, gnumeric: node("Style", attrs, "",
      [...(font ? [node("Font", font.attributes, font.name)] : []), ...(borders.length ? [node("StyleBorder", {}, "", borders)] : [])]) } };
  };
  const resultSheets = [];
  let activeSheet: string | undefined;
  for (const sheet of sheets) {
    if (sheet.chart) {
      try {
        if (sheet.revision !== 8) throw new SsconvertError("unsupported-feature", "Unsupported BIFF chart revision");
        sheet.unsupportedRecords.push(await readBiffChart(sheet.records, externalSheets, palette, context));
      } catch (error) {
        if (!(error instanceof SsconvertError) || error.code !== "unsupported-feature") throw error;
        unsupported.push({ source: "biff", kind: "non-worksheet", disposition: "dropped", data: { name: sheet.name, type: 0x20 } });
        await context.diagnostic?.({ code: "biff-chart-loss", severity: "warning", message: error.message });
      }
    }
    const metadata = "get" in sheet.records ? await readBiffMetadataSource(sheet.records, sheet.revision, sheet.codepage, context) :
      readBiffMetadata(sheet.records, sheet.revision, sheet.codepage, context);
    sheet.unsupportedRecords.push(...metadata.records); Object.assign(sheet.view, metadata.view);
    if (metadata.records.some(record => record.kind === "worksheet-picture"))
      await context.diagnostic?.({ code: "biff-picture-loss", severity: "warning",
        message: `Unsupported BIFF worksheet pictures in sheet "${sheet.name}": export would lose embedded images` });
    if (metadata.active) activeSheet = sheet.id;
    const cells: Cell[] = [];
    const formulaGroups: FormulaGroup[] = [];
    for (const group of sheet.groups) {
      try { formulaGroups.push({ id: group.id, kind: group.kind === "table" ? "array" : group.kind, range: group.range,
        expression: accountText(group.expression ?? await formula(group.tokens, group.arrays, sheet.revision, sheet.codepage, group.range.startRow, group.range.startColumn, sheet, group.kind === "shared")),
        ...(arrayFormulas.has(group.tokens) ? { arrayStringLiterals: true } : {}) }); }
      catch (error) { if (!(error instanceof SsconvertError) || error.code !== "unsupported-feature") throw error;
        await context.diagnostic?.({ code: "biff-loss-warning", severity: "warning", message: error.message }); }
    }
    async function* renderCells(): AsyncGenerator<Cell> {
      const pendingCells: AsyncIterable<PendingCell> | PendingCell[] = source ? source.store.cells(sheet.ordinal) : sheet.cells;
      for await (const pending of pendingCells) {
        context.signal.throwIfAborted(); let cell = pending.cell;
        if (pending.tokens) {
          try {
            let tokens = pending.tokens, arrays = pending.arrays;
            let formulaRow = cell.row, formulaColumn = cell.column, shared = false, expression: string | undefined;
            const opcode = tokenOpcode(tokens);
            if (opcode === 1 || opcode === 2) {
              if (tokens.length !== (pending.revision >= 3 ? 5 : 4)) invalidBiff(opcode === 2 ? "invalid ptgTbl length" : "invalid ptgExp length");
              const exp = new Binary(await tokenBytes(tokens)), row = exp.u16(1), column = pending.revision >= 3 ? exp.u16(3) : exp.u8(3);
              const group = sheet.groups.find(group => group.keyRow === row && group.keyColumn === column &&
                (group.kind === "table") === (opcode === 2));
              if (!group) invalidBiff(opcode === 2 ? "unresolved data-table formula" : "unresolved shared/array formula");
              if (cell.row < group.range.startRow || cell.row > group.range.endRow || cell.column < group.range.startColumn || cell.column > group.range.endColumn)
                invalidBiff("formula outside group range");
              tokens = group.tokens; arrays = group.arrays;
              expression = group.expression;
              shared = group.kind === "shared";
              if (formulaGroups.some(materialized => materialized.id === group.id)) cell = { ...cell, formulaGroup: group.id };
              if (group.kind !== "shared") { formulaRow = group.range.startRow; formulaColumn = group.range.startColumn; }
            }
            cell = { ...cell, formula: accountText(expression ?? await formula(tokens, arrays, pending.revision, pending.codepage, formulaRow, formulaColumn, sheet, shared)),
              ...(arrayFormulas.has(tokens) ? { arrayStringLiterals: true } : {}) };
          }
          catch (error) {
            if (!(error instanceof SsconvertError) || error.code !== "unsupported-feature") throw error;
            sheet.unsupportedRecords.push({ source: "biff", kind: "untranslated-formula", disposition: "retained", data: {
              row: cell.row, column: cell.column, tokens: Array.from(await tokenBytes(pending.tokens), byte => byte.toString(16).padStart(2, "0")).join("") } });
            await context.diagnostic?.({ code: "biff-loss-warning", severity: "warning", message: error.message });
          }
        }
        const formatted = { ...cell, ...await style(pending.xf) };
        if (cell.richText) {
          const runs: RichTextRun[] = [];
          for (const run of cell.richText) {
            accountFormulaWork(1);
            const font = await fontTable.get(Number(run.attributes["biff-font-index"]));
            if (!font) invalidBiff("invalid rich string font index");
            const attrs = font.attributes;
            runs.push({ start: run.start, end: run.end, attributes: {
              family: font.name, size: attrs.Unit! * 1024, bold: attrs.Bold!, italic: attrs.Italic!,
              ...(attrs.StrikeThrough ? { strikethrough: attrs.StrikeThrough } : {}),
              underline: ["none", "single", "double", "singleAccounting", "doubleAccounting"][attrs.Underline!]!,
              ...(attrs.Script === 1 ? { superscript: 1 } : attrs.Script === -1 ? { subscript: 1 } : {}),
              color: color(font.color).split(":").map(component => (Number.parseInt(component, 16) >> 8).toString(16).padStart(2, "0")).join("x")
            } });
          }
          formatted.richText = runs;
        }
        for (const link of sheet.hyperlinks) {
          accountFormulaWork(1);
          const r = link.range;
          if (cell.row < r.startRow || cell.row > r.endRow || cell.column < r.startColumn || cell.column > r.endColumn) continue;
          const current = formatted.style?.gnumeric as ReturnType<typeof node> | undefined;
          formatted.style = { ...formatted.style, gnumeric: { ...(current ?? node("Style", {})),
            children: [...(current?.children ?? []).filter(child => !child || typeof child !== "object" || !("name" in child) || child.name !== "HyperLink"),
              node("HyperLink", { type: link.type, target: link.target })] } };
        }
        yield formatted;
      }
    }
    if (source) source.readers.set(sheet.id, renderCells);
    else for await (const cell of renderCells()) cells.push(cell);
    const rows: AxisMetadata[] = [];
    const defaultHeight = Number(sheet.view.defaultRowHeight ?? 12.75);
    if (source) source.axes.set(sheet.id, { rows: sheet.rows, defaultHeight, columns: sheet.columns });
    else for await (const row of replayBiffRows(sheet.rows, defaultHeight)) rows.push(row);
    resultSheets.push({ id: sheet.id, name: sheet.name, cells, visibility: sheet.visibility,
      size: { rows: sheet.modernCells || ver >= 8 ? 65536 : 16384, columns: 256 },
      ...(sheet.merges.length ? { merges: sheet.merges } : {}), ...(source || rows.length ? { rows } : {}),
      ...(source ? { columns: [] } : Array.isArray(sheet.columns) && sheet.columns.length ? { columns: sheet.columns } : {}), ...(Object.keys(sheet.view).length ? { view: sheet.view } : {}),
      ...(formulaGroups.length ? { formulaGroups } : {}),
      ...(sheet.labelRanges.length ? { labelRanges: sheet.labelRanges } : {}),
      ...(sheet.unsupportedRecords.length ? { unsupportedRecords: sheet.unsupportedRecords } : {}) });
  }
  const propertyStreams = decryptedProperties ?? propertySources ?? streams;
  for (const [name, bytes] of decryptedProperties ?? []) {
    if (["\u0005SUMMARYINFORMATION", "\u0005DOCUMENTSUMMARYINFORMATION"].includes(name.toUpperCase())) continue;
    const range = propertyRange(bytes, context);
    accountFormulaWork(range.size * 2); metadataBytes += range.size * 2;
    if (metadataBytes > (context.limits.workbookTextBytes ?? context.limits.inputBytes * 2))
      throw new SsconvertError("resource-limit", "ssconvert BIFF metadata byte limit exceeded");
    let hex = "";
    for (let at = 0; at < range.size;) {
      const chunk = await range.read(at, 16384); at += chunk.length;
      hex += Array.from(chunk, byte => byte.toString(16).padStart(2, "0")).join("");
    }
    unsupported.push({ source: "biff", kind: "encrypted-ancillary", disposition: "retained",
      data: { stream: accountText(name), bytes: accountText(hex) } });
    await context.diagnostic?.({ code: "biff-loss-warning", severity: "warning", message: `BIFF encrypted ancillary stream ${name} retained without interpretation` });
  }
  const properties = propertyStreams ? await readBiffProperties(propertyStreams, context, accountText, accountFormulaWork, unsupported) : {};
  const defaultStyle = (await style(0)).style?.gnumeric;
  return { sheets: resultSheets, dateSystem, calculationMode, automaticLabelLookup, iteration: { enabled: iterationEnabled, maximum, tolerance },
    ...(defaultStyle === undefined ? {} : { view: { defaultStyle } }),
    ...(Object.keys(properties).length ? { properties } : {}),
    ...(activeSheet === undefined ? {} : { activeSheet }),
    ...(materializedNames.length ? { names: materializedNames } : {}), ...(unsupported.length ? { unsupportedRecords: unsupported } : {}) };
}

function rk(bits: number): number {
  let value: number;
  if (bits & 2) value = bits >> 2;
  else { const bytes = new Uint8Array(8), view = new DataView(bytes.buffer); view.setUint32(4, bits & 0xfffffffc, true); value = view.getFloat64(0, true); }
  if (!Number.isFinite(value)) invalidBiff("nonfinite RK number"); return bits & 1 ? value / 100 : value;
}
