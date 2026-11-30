import { expandAxes } from "@poe-code/spreadsheet-ast";
import { type BiffRecordOutput } from "./biff-staged-output.js";
import { SsconvertError, type CapabilityContext, type RangeSource } from "@poe-code/spreadsheet-engine/contracts";
import { parseA1, type Sheet, type Workbook, type UnsupportedRecord } from "@poe-code/spreadsheet-ast";
import { metadataNode, type MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { words } from "./biff-write-binary.js";
import { biffString } from "./biff-write.js";
import { biffProtectionPermissions, biffHeaderParts } from "./biff-metadata.js";
import { excelColumnWidthPoints } from "@poe-code/spreadsheet-engine/codecs/excel-column-width";
import { writeBiffLabelRanges } from "./biff-label-ranges.js";

function concat(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let at = 0;
  for (const part of parts) { result.set(part, at); at += part.length; } return result;
}
function escher(type: number, instance: number, version: number, data: Uint8Array): Uint8Array {
  const header = new Uint8Array(8), view = new DataView(header.buffer);
  view.setUint16(0, instance << 4 | version, true); view.setUint16(2, type, true); view.setUint32(4, data.length, true);
  return concat(header, data);
}
function dwords(...values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 4), view = new DataView(bytes.buffer);
  values.forEach((value, i) => view.setUint32(i * 4, value, true)); return bytes;
}

function viewFlag(sheet: Sheet, name: string, fallback = false): boolean {
  const attributes = sheet.view?.gnumeric;
  const value = attributes && typeof attributes === "object" && !Array.isArray(attributes)
    ? (attributes as Readonly<Record<string, unknown>>)[name] : undefined;
  return value === undefined ? fallback : value === true || value === 1 || value === "1" || value === "true";
}

export class BiffMetadataWriter {
  private work = 0;
  private readonly records = new Map<Sheet, { record: Sheet["unsupportedRecords"] extends readonly (infer T)[] | undefined ? T : never; node?: MetadataNode }[]>();
  private readonly comments = new Map<Sheet, MetadataNode[]>();
  readonly exported = new Set<UnsupportedRecord>();
  constructor(readonly book: Workbook, readonly context: CapabilityContext, readonly maxRows: number,
    readonly defaultFont = { name: "Sans", points: 10 }) {
    for (const sheet of book.sheets) {
      const records = (sheet.unsupportedRecords ?? []).map(record => ({ record, ...(record.data === undefined ? {} : { node: metadataNode(record.data, amount => this.charge(amount))! }) }));
      this.records.set(sheet, records);
      this.comments.set(sheet, records.flatMap(r => r.record.kind === "Objects" ? r.node?.children.filter(n => ["CellComment", "GnmCellComment"].includes(n.name)) ?? [] : []));
    }
  }
  private charge(amount = 1): void {
    this.context.signal.throwIfAborted(); this.work += amount;
    if (this.work > (this.context.limits.workbookWork ?? this.context.limits.outputBytes * 8)) throw new SsconvertError("resource-limit", "ssconvert BIFF metadata work limit exceeded");
  }
  async prepare(): Promise<void> {
    for (const sheet of this.book.sheets) {
      const admitted: MetadataNode[] = [];
      for (const comment of this.comments.get(sheet)!) {
        this.charge(); const pos = parseA1(comment.attributes.ObjectBound?.split(":")[0] ?? "A1");
        if (pos.row >= this.maxRows || pos.column >= 256) {
          await this.context.diagnostic?.({ code: "biff-loss-warning", severity: "warning", message: `Unsupported Excel BIFF comment anchor: ${comment.attributes.ObjectBound}` });
        } else admitted.push(comment);
      }
      this.comments.set(sheet, admitted);
    }
  }
  async loss(source: Uint8Array | RangeSource, sheet?: Sheet, start = 0,
    end = source instanceof Uint8Array ? source.length : source.size): Promise<void> {
    const records: readonly UnsupportedRecord[] = sheet ? sheet.unsupportedRecords ?? [] : this.book.unsupportedRecords ?? [];
    const wanted = new Map<number, Set<string>>(), emitted = new Map<number, Set<string>>();
    const margins = new Map<number, Map<number, Set<string>>>(), seenMargins = new Map<number, Map<number, Set<string>>>();
    const fields: Readonly<Record<string, readonly [number, number]>> = { left: [0x26, 0], right: [0x27, 0], top: [0x28, 0], bottom: [0x29, 0], header: [0xa1, 16], footer: [0xa1, 24] };
    const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    const margin = (name: string, value: string) => {
      if (!Object.hasOwn(fields, name) || !value.trim() || !Number.isFinite(Number(value)) || Number(value) < 0) return undefined;
      const [opcode, offset] = fields[name]!, bytes = new Uint8Array(8);
      new DataView(bytes.buffer).setFloat64(0, Number(value), true);
      return { opcode, offset, encoded: hex(bytes) };
    };
    const want = (opcode: number, encoded: string) => {
      const values = wanted.get(opcode) ?? new Set<string>(); values.add(encoded); wanted.set(opcode, values);
    };
    const printFlags: Readonly<Record<string, number>> = { headings: 0x2a, gridLines: 0x2b, horizontalCentered: 0x83, verticalCentered: 0x84 };
    for (const record of records) {
      if (record.source === "biff" && record.data && typeof record.data === "object" && !Array.isArray(record.data)) {
        const data = record.data as Readonly<Record<string, unknown>>;
        if (typeof data.opcode === "number" && typeof data.bytes === "string") want(data.opcode, data.bytes);
      }
      if (record.kind === "printOptions") for (const opcode of Object.values(printFlags)) { want(opcode, "0000"); want(opcode, "0100"); }
      if (record.kind === "pageMargins") {
        const node = sheet ? this.records.get(sheet)?.find(r => r.record === record)?.node : undefined;
        for (const [name, value] of Object.entries(node?.attributes ?? {})) {
          const field = margin(name, value); if (!field) continue;
          const offsets = margins.get(field.opcode) ?? new Map<number, Set<string>>(), values = offsets.get(field.offset) ?? new Set<string>();
          values.add(field.encoded); offsets.set(field.offset, values); margins.set(field.opcode, offsets);
        }
      }
    }
    const read = async (position: number, length: number) => {
      if (source instanceof Uint8Array) return source.subarray(position, position + length);
      const bytes = new Uint8Array(length);
      for (let at = 0; at < length;) {
        this.context.signal.throwIfAborted();
        const part = await source.read(position + at, Math.min(16384, length - at)); this.context.signal.throwIfAborted();
        if (!part.length || part.length > Math.min(16384, length - at)) throw new SsconvertError("io", "Truncated BIFF output metadata");
        bytes.set(part, at); at += part.length;
      }
      return bytes;
    };
    for (let at = start; at + 4 <= end;) {
      this.charge(); const header = await read(at, 4), view = new DataView(header.buffer, header.byteOffset, 4);
      const opcode = view.getUint16(0, true), length = view.getUint16(2, true);
      if (wanted.has(opcode) || margins.has(opcode)) {
        const bytes = await read(at + 4, Math.min(length, end - at - 4)), encoded = hex(bytes);
        if (wanted.get(opcode)?.has(encoded)) { const values = emitted.get(opcode) ?? new Set<string>(); values.add(encoded); emitted.set(opcode, values); }
        for (const [offset, wantedValues] of margins.get(opcode) ?? []) {
          const value = encoded.slice(offset * 2, offset * 2 + 16);
          if (wantedValues.has(value)) {
            const offsets = seenMargins.get(opcode) ?? new Map<number, Set<string>>(), values = offsets.get(offset) ?? new Set<string>();
            values.add(value); offsets.set(offset, values); seenMargins.set(opcode, offsets);
          }
        }
      }
      at += length + 4;
    }
    for (const record of records) {
      this.charge();
      if (this.exported.has(record)) continue;
      if (record.source === "biff" && record.data && typeof record.data === "object" && !Array.isArray(record.data)) {
        const data = record.data as Readonly<Record<string, unknown>>;
        if (typeof data.opcode === "number" && typeof data.bytes === "string" && emitted.get(data.opcode)?.has(data.bytes)) continue;
      }
      if (["PrintInformation", "Styles", "Rows", "Cols"].includes(record.kind)) continue;
      const node = sheet ? this.records.get(sheet)?.find(r => r.record === record)?.node : undefined;
      if (record.kind === "printOptions" && node?.namespace === "http://schemas.openxmlformats.org/spreadsheetml/2006/main" &&
        !node.text.trim() && !node.children.length && Object.entries(node.attributes).every(([name, value]) =>
          Object.hasOwn(printFlags, name) && ["0", "1", "false", "true"].includes(value) &&
          emitted.get(printFlags[name]!)?.has(value === "1" || value === "true" ? "0100" : "0000"))) continue;
      if (record.kind === "pageMargins" && node?.namespace === "http://schemas.openxmlformats.org/spreadsheetml/2006/main" &&
        !node.text.trim() && !node.children.length && Object.entries(node.attributes).every(([name, value]) => {
          const field = margin(name, value);
          return !!field && !!seenMargins.get(field.opcode)?.get(field.offset)?.has(field.encoded);
        })) continue;
      if (record.kind === "Objects" && node?.children.every(n => ["CellComment", "GnmCellComment"].includes(n.name))) continue;
      await this.context.diagnostic?.({ code: "biff-loss-warning", severity: "warning", message: `Unsupported Excel BIFF export metadata: ${record.kind}` });
    }
  }
  async workbookProtection(output: BiffRecordOutput): Promise<void> {
    const fields: Readonly<Record<string, number>> = { WINDOWPROTECT: 0x19, PROTECT: 0x12, PASSWORD: 0x13 };
    const values = new Map(Object.values(fields).map(opcode => [opcode, words(0)]));
    for (const record of this.book.unsupportedRecords ?? []) {
      this.charge();
      if (record.kind !== "workbookProtection") continue;
      const node = metadataNode(record.data, amount => this.charge(amount));
      if (!node || node.name !== "workbookProtection" || node.namespace !== "http://schemas.openxmlformats.org/spreadsheetml/2006/main") continue;
      let complete = !node.children.length && !node.text.trim();
      for (const [name, value] of Object.entries(node.attributes)) {
        this.charge();
        if (name === "lockStructure" || name === "lockWindows") {
          if (!["0", "1", "false", "true"].includes(value)) { complete = false; continue; }
          values.set(name === "lockStructure" ? 0x12 : 0x19, words(value === "1" || value === "true" ? 1 : 0));
        } else if (name === "workbookPassword") {
          if (value.length < 1 || value.length > 4 || ![...value].every(character => "0123456789abcdefABCDEF".includes(character))) { complete = false; continue; }
          values.set(0x13, words(Number.parseInt(value, 16)));
        } else complete = false;
      }
      if (complete) this.exported.add(record);
      break;
    }
    for (const record of this.book.unsupportedRecords ?? []) {
      this.charge();
      if (record.source !== "biff" || !Object.hasOwn(fields, record.kind)) continue;
      const opcode = fields[record.kind]!;
      const data = record.data as { opcode?: unknown; bytes?: unknown } | undefined;
      if (Array.isArray(data) || data?.opcode !== opcode || typeof data.bytes !== "string") continue;
      const bytes = data.bytes;
      if (opcode === 0x12 ? bytes.length > 4 || bytes.length % 2 !== 0 : bytes.length !== 4) continue;
      this.charge(bytes.length);
      if (![...bytes].every(character => "0123456789abcdefABCDEF".includes(character))) continue;
      values.set(opcode, Uint8Array.from({ length: bytes.length / 2 }, (_, index) => Number.parseInt(bytes.slice(index * 2, index * 2 + 2), 16)));
      this.exported.add(record);
    }
    for (const [opcode, bytes] of values) await output.record(opcode, bytes);
  }
  async global(output: BiffRecordOutput): Promise<void> {
    const groups = this.book.sheets.filter(sheet => this.comments.get(sheet)!.length);
    if (!groups.length) return;
    const counts = groups.map(sheet => this.comments.get(sheet)!.length + 1), last = groups.length * 1024 + counts.at(-1)!;
    const dgg = concat(dwords(last, groups.length + 1, counts.reduce((sum, count) => sum + count, 0), groups.length),
      ...counts.map((count, i) => dwords(i + 1, count)));
    await output.record(0xeb, escher(0xf000, 0, 15, escher(0xf006, 0, 0, dgg)));
  }
  async view(output: BiffRecordOutput, sheet: Sheet, revision: 7 | 8, active: boolean): Promise<void> {
    await writeBiffLabelRanges(sheet, revision, output, amount => this.charge(amount));
    const layouts = this.records.get(sheet)!.filter(r => r.record.kind === "SheetLayout");
    const layout = layouts[0]?.node, freeze = layout?.children.find(n => n.name === "FreezePanes");
    const position = (source: string) => {
      const value = parseA1(source);
      if (value.row >= this.maxRows || value.column >= 256)
        throw new SsconvertError("unsupported-feature", "Unsupported Excel BIFF sheet layout position");
      return value;
    };
    const scroll = position(layout?.attributes.TopLeft ?? "A1"), origin = freeze ? position(freeze.attributes.FrozenTopLeft ?? "A1") : scroll;
    const end = freeze ? position(freeze.attributes.UnfrozenTopLeft ?? "A1") : origin;
    const x = end.column - origin.column, y = end.row - origin.row;
    if (x < 0 || y < 0) throw new SsconvertError("unsupported-feature", "Unsupported Excel BIFF reversed frozen layout");
    const frozen = !!(x || y), zoom = Math.round(Number(sheet.view?.zoom ?? 1) * 100);
    const hideColumns = viewFlag(sheet, "HideColHeader"), hideRows = viewFlag(sheet, "HideRowHeader");
    if (hideColumns !== hideRows) {
      await this.context.diagnostic?.({ code: "biff-loss-warning", severity: "warning",
        message: "Excel BIFF combines row and column header visibility; both headers are shown" });
      this.charge();
    }
    const flags = 0x20 | (active ? 0x600 : 0) | (frozen ? 0x108 : 0) |
      (viewFlag(sheet, "DisplayFormulas") ? 1 : 0) | (viewFlag(sheet, "HideGrid") ? 0 : 2) |
      (!hideColumns || !hideRows ? 4 : 0) | (viewFlag(sheet, "HideZero") ? 0 : 0x10) |
      (viewFlag(sheet, "RTL_Layout") ? 0x40 : 0) | (viewFlag(sheet, "DisplayOutlines", true) ? 0x80 : 0);
    const row = y ? origin.row : scroll.row, column = x ? origin.column : scroll.column;
    await output.record(0x23e, revision === 8 ? words(flags, row, column, 64, 0, 0, zoom, zoom, 0) :
      words(flags, row, column, 64, 0));
    await output.record(0xa0, words(zoom, 100));
    if (frozen) await output.record(0x41, words(x, y, scroll.row, scroll.column, x ? y ? 0 : 1 : 2));
    if (layouts.length === 1 && layout && !layout.text && Object.keys(layout.attributes).every(key => key === "TopLeft") &&
      layout.children.length <= 1 && layout.children.every(node => node === freeze && !node.text && !node.children.length &&
        Object.keys(node.attributes).every(key => key === "FrozenTopLeft" || key === "UnfrozenTopLeft"))) this.exported.add(layouts[0]!.record);
  }
  async sheet(output: BiffRecordOutput, sheet: Sheet, revision: 7 | 8): Promise<void> {
    const columnWidthPoints = excelColumnWidthPoints(this.defaultFont.name, this.defaultFont.points);
    const defaultHeight = Number(sheet.view?.defaultRowHeight ?? 12.75);
    const heightTwips = Math.floor(defaultHeight * 20 + 1e-6);
    if (!Number.isFinite(defaultHeight) || heightTwips < 1 || heightTwips > 65535)
      throw new SsconvertError("unsupported-feature", "Unsupported Excel BIFF default row height");
    await output.record(0x225, words(0, heightTwips));
    const defaultWidth = Number(sheet.view?.defaultColumnWidth ?? 48);
    const defaultCharacters = Math.max(0, Math.round((defaultWidth - 3.75) / columnWidthPoints));
    if (!Number.isFinite(defaultWidth) || defaultWidth < 0 || defaultCharacters > 65535)
      throw new SsconvertError("unsupported-feature", "Unsupported Excel BIFF default column width");
    await output.record(0x55, words(defaultCharacters));
    if (viewFlag(sheet, "Protected")) await output.record(0x12, words(1));
    const passwordHash = sheet.view?.protectedPasswordHash;
    if (passwordHash !== undefined) {
      if (typeof passwordHash !== "number" || !Number.isInteger(passwordHash) || passwordHash < 0 || passwordHash > 0xffff)
        throw new SsconvertError("unsupported-feature", "Invalid Excel BIFF sheet password hash");
      await output.record(0x13, words(passwordHash));
      for (const { record } of this.records.get(sheet)!) {
        this.charge();
        const data = record.data as { opcode?: unknown; bytes?: unknown } | undefined;
        if (record.source === "biff" && record.kind === "PASSWORD" && !Array.isArray(data) && data?.opcode === 0x13 &&
          typeof data.bytes === "string" && data.bytes.length === 4 && [...data.bytes].every(character => "0123456789abcdefABCDEF".includes(character)))
          this.exported.add(record);
      }
    }
    const allowed = sheet.view?.protectedAllow;
    if (allowed !== undefined) {
      if (!allowed || typeof allowed !== "object" || Array.isArray(allowed))
        throw new SsconvertError("unsupported-feature", "Invalid Excel BIFF sheet protection permission settings");
      const permissions = allowed as Readonly<Record<string, unknown>>;
      for (const name in permissions) {
        this.charge();
        if (Object.hasOwn(permissions, name) && (!biffProtectionPermissions.some(field => field === name) || typeof permissions[name] !== "boolean"))
          throw new SsconvertError("unsupported-feature", "Invalid Excel BIFF sheet protection permission: " + name);
      }
      let flags = 0;
      biffProtectionPermissions.forEach((name, bit) => {
        this.charge();
        const value = Object.hasOwn(permissions, name) ? permissions[name] : undefined;
        if (value === true || value === undefined && (name === "selectLockedCells" || name === "selectUnlockedCells")) flags |= 1 << bit;
      });
      if (revision === 7) {
        if (flags !== 0x4400) await this.context.diagnostic?.({ code: "biff-loss-warning", severity: "warning",
          message: "Excel BIFF7 cannot preserve sheet protection permissions" });
      } else {
        const protection = new Uint8Array(23), permissionView = new DataView(protection.buffer);
        permissionView.setUint16(0, 0x867, true); permissionView.setUint16(12, 2, true);
        protection[14] = 1; permissionView.setInt32(15, -1, true); permissionView.setUint16(19, flags, true);
        await output.record(0x867, protection);
        const prefix = Array.from(protection.subarray(0, 19), byte => byte.toString(16).padStart(2, "0")).join("");
        for (const { record } of this.records.get(sheet)!) {
          this.charge();
          const data = record.data as { opcode?: unknown; bytes?: unknown } | undefined;
          if (record.source !== "biff" || record.kind !== "SHEETPROTECTION" || Array.isArray(data) ||
            data?.opcode !== 0x867 || typeof data.bytes !== "string" || data.bytes.length !== 46) continue;
          this.charge(46);
          const bytes = data.bytes.toLowerCase();
          if (bytes.slice(0, 38) === prefix && bytes.endsWith("0000") &&
            [...bytes].every(character => "0123456789abcdef".includes(character)) && Number.parseInt(bytes.slice(40, 42), 16) < 0x80)
            this.exported.add(record);
        }
      }
    }
    const depth = (records: Sheet["rows"], maximum: number): number => {
      let level = 0;
      for (const record of records ?? []) {
        this.charge();
        if (record.index < maximum) level = Math.max(level, Math.min(record.outlineLevel ?? 0, 7));
      }
      return level ? level + 1 : 0;
    };
    const rowDepth = depth(sheet.rows, this.maxRows), columnDepth = depth(sheet.columns, 256);
    await output.record(0x80, words(rowDepth ? 5 + 12 * rowDepth : 0, columnDepth ? 5 + 12 * columnDepth : 0, rowDepth, columnDepth));
    const records = this.records.get(sheet)!, print = records.find(r => r.record.kind === "PrintInformation")?.node;
    for (const { record } of records) {
      if (record.source !== "biff") continue;
      const data = record.data as { bytes?: unknown } | undefined;
      if (record.kind === "DEFCOLWIDTH" || record.kind === "DEFAULTROWHEIGHT_v0" ||
        record.kind === "DEFAULTROWHEIGHT_v2" && typeof data?.bytes === "string" && data.bytes.startsWith("0000")) this.exported.add(record);
    }
    const child = (name: string) => print?.children.find(n => n.name === name);
    const flag = (name: string) => Number(child(name)?.attributes.value ?? 0);
    await output.record(0x81, words(1 | (viewFlag(sheet, "OutlineSymbolsBelow", true) ? 0x40 : 0) |
      (viewFlag(sheet, "OutlineSymbolsRight", true) ? 0x80 : 0) | (viewFlag(sheet, "DisplayOutlines", true) ? 0x400 : 0) |
      (["fit", "size_fit"].includes(child("Scale")?.attributes.type ?? "") ? 0x100 : 0)));
    await output.record(0x2a, words(flag("titles"))); await output.record(0x2b, words(flag("grid")));
    await output.record(0x83, words(flag("hcenter"))); await output.record(0x84, words(flag("vcenter")));
    for (const [name, opcode, fallback] of [["left", 0x26, 72], ["right", 0x27, 72], ["top", 0x28, 120], ["bottom", 0x29, 120]] as const) {
      const bytes = new Uint8Array(8); new DataView(bytes.buffer).setFloat64(0,
        Number(child("Margins")?.children.find(n => n.name === name)?.attributes.Points ?? fallback) / 72, true); await output.record(opcode, bytes);
    }
    const setup = new Uint8Array(34), view = new DataView(setup.buffer), scale = child("Scale")?.attributes;
    view.setUint16(0, ({ na_letter: 1, na_legal: 5, iso_a3: 8, iso_a4: 9, iso_a5: 11 } as Record<string, number>)[child("paper")?.text ?? "iso_a4"] ?? 9, true);
    const copies = Number(child("copies")?.attributes.value ?? 1);
    if (!Number.isInteger(copies) || copies < 0 || copies > 65535)
      throw new SsconvertError("unsupported-feature", "Unsupported Excel BIFF print copies");
    const firstPageSetting = child("first_page_number")?.attributes.value;
    const firstPage = Number(firstPageSetting ?? 1), manualStart = child("use_first_page_number")?.attributes.value;
    if (manualStart !== undefined && !["0", "1", "false", "true"].includes(manualStart))
      throw new SsconvertError("unsupported-feature", "Invalid Excel BIFF first page enable flag");
    const useFirstPage = manualStart === undefined ? firstPageSetting !== undefined && firstPage >= 0 : manualStart === "1" || manualStart === "true";
    if (!Number.isInteger(firstPage) || firstPage < -1 || firstPage > 65535 || useFirstPage && firstPage < 0)
      throw new SsconvertError("unsupported-feature", "Unsupported Excel BIFF first page number");
    view.setUint16(2, Number(scale?.percentage ?? 100), true); view.setUint16(4, firstPage, true);
    view.setUint16(6, Number(scale?.cols ?? 1), true); view.setUint16(8, Number(scale?.rows ?? 1), true);
    const placement = child("comments")?.attributes.placement;
    const errorMode = Math.max(0, ["GNM_PRINT_ERRORS_AS_DISPLAYED", "GNM_PRINT_ERRORS_AS_BLANK", "GNM_PRINT_ERRORS_AS_DASHES", "GNM_PRINT_ERRORS_AS_NA"]
      .indexOf(child("errors")?.attributes.PrintErrorsAs ?? "GNM_PRINT_ERRORS_AS_DISPLAYED"));
    if (revision === 7 && placement === "GNM_PRINT_COMMENTS_AT_END") await this.context.diagnostic?.({ code: "biff-loss-warning", severity: "warning",
      message: "Excel BIFF7 cannot print comments at the end; using in-place comments" });
    if (revision === 7 && errorMode) await this.context.diagnostic?.({ code: "biff-loss-warning", severity: "warning",
      message: "Excel BIFF7 cannot change printed error values; using displayed errors" });
    view.setUint16(10, (useFirstPage ? 0x80 : 0) | (child("orientation")?.text === "landscape" ? 0 : 2) | (child("order")?.text === "r_then_d" ? 1 : 0) | (flag("monochrome") ? 8 : 0) | (flag("draft") ? 16 : 0) |
      (["GNM_PRINT_COMMENTS_IN_PLACE", "GNM_PRINT_COMMENTS_AT_END"].includes(placement ?? "") ? 0x20 : 0) |
      (revision === 8 ? (placement === "GNM_PRINT_COMMENTS_AT_END" ? 0x200 : 0) | errorMode << 10 : 0), true);
    view.setUint16(12, 600, true); view.setUint16(14, 600, true);
    view.setFloat64(16, Number(child("Margins")?.children.find(n => n.name === "header")?.attributes.Points ?? 72) / 72, true);
    view.setFloat64(24, Number(child("Margins")?.children.find(n => n.name === "footer")?.attributes.Points ?? 72) / 72, true); view.setUint16(32, copies, true); await output.record(0xa1, setup);
    const substitutions: Readonly<Record<string, string>> = { PAGE: "P", PAGES: "N", DATE: "D", TIME: "T", FILE: "F", TAB: "A", PATH: "Z" };
    for (const [name, opcode, fallback] of [["Header", 0x14, "&C&A"], ["Footer", 0x15, "&CPage &P"]] as const) {
      const node = child(name); let text = node ? "" : fallback;
      for (const [part, marker] of [["Left", "L"], ["Middle", "C"], ["Right", "R"]] as const) {
        const source = node?.attributes[part]; if (!source) continue;
        text += "&" + marker;
        for (let at = 0; at < source.length; at++) {
          if (source[at] === "&" && source[at + 1] === "[") { const end = source.indexOf("]", at + 2), replacement = substitutions[source.slice(at + 2, end)];
            if (end >= 0 && replacement) { text += "&" + replacement; at = end; continue; } }
          text += source[at] === "&" ? "&&" : source[at];
        }
      }
      const original = sheet.view?.[name === "Header" ? "printHeader" : "printFooter"];
      if (node && typeof original === "string") {
        this.charge(original.length);
        const { sections } = biffHeaderParts(original);
        // Keep the imported token spelling (including formatting controls)
        // when the normalized sections are unchanged. Explicit edits win.
        if (Object.entries(sections).every(([side, value]) => value === (node.attributes[side] ?? ""))) text = original;
      }
      await output.record(opcode, biffString(text, revision, this.context, revision === 8 ? 2 : 1));
    }
    for (const [name, opcode] of [["hPageBreaks", 0x1b], ["vPageBreaks", 0x1a]] as const) {
      const step = revision === 8 ? 6 : 2;
      const maximum = Math.floor((output.maximumRecord - 4) / step);
      const breaks = (child(name)?.children.filter(n => n.name === "break" && n.attributes.type !== "auto") ?? []).slice(0, maximum);
      if (breaks.length) await output.record(opcode, words(breaks.length, ...breaks.flatMap(n => revision === 8 ? [Number(n.attributes.pos), 0, name === "hPageBreaks" ? 256 : 65536] : [Number(n.attributes.pos)])));
    }
    for (const row of expandAxes(sheet.rows ?? [], 0, this.maxRows)) {
      const height = row.sizePoints ?? defaultHeight, twips = Math.floor(height * 20 + 1e-6);
      if (!Number.isFinite(height) || twips < 1 || twips > 32767 && twips !== heightTwips)
        throw new SsconvertError("unsupported-feature", "Unsupported Excel BIFF row height");
      const imported = metadataNode(row.style?.gnumeric, amount => this.charge(amount));
      const hardSize = imported ? imported.attributes.HardSize === "1" : true;
      await output.record(0x208, words(row.index, 0, 256, twips > 32767 ? 0x8000 : twips, 0, 0,
        0x100 | (hardSize ? 0x40 : 0) | (row.hidden ? 32 : 0) | (row.collapsed ? 16 : 0) | Math.min(row.outlineLevel ?? 0, 7), 15));
    }
    for (const column of expandAxes(sheet.columns ?? [], 0, 256)) await output.record(0x7d,
      words(column.index, column.index, Math.round((column.sizePoints ?? defaultWidth) / columnWidthPoints * 256), 15,
        (column.hidden ? 1 : 0) | (column.collapsed ? 0x1000 : 0) | Math.min(column.outlineLevel ?? 0, 7) << 8, 0));
    if (revision === 7) await this.legacyComments(output, sheet);
    else await this.drawComments(output, sheet);
  }
  async links(output: BiffRecordOutput, sheet: Sheet, revision: 7 | 8): Promise<void> {
    if (revision === 8) for (const cell of sheet.cells) {
      if (cell.row >= this.maxRows || cell.column >= 256) continue;
      const node = metadataNode(cell.style?.gnumeric, amount => this.charge(amount)), link = node?.children.find(n => n.name === "HyperLink");
      if (!link) continue;
      const target = biffString(link.attributes.target ?? "", 8, this.context).subarray(3), zero = new Uint8Array(2);
      const range = words(cell.row, cell.row, cell.column, cell.column);
      const guid = new Uint8Array([0xd0, 0xc9, 0xea, 0x79, 0xf9, 0xba, 0xce, 0x11, 0x8c, 0x82, 0, 0xaa, 0, 0x4b, 0xa9, 0x0b]);
      const type = link.attributes.type;
      if (type === "GnmHLinkCurWB") await output.record(0x1b8, concat(range, guid, dwords(2, 8, target.length / 2 + 1), target, zero));
      else if (type === "GnmHLinkURL" || type === "GnmHLinkEMail") {
        const moniker = new Uint8Array(guid); moniker[0] = 0xe0;
        await output.record(0x1b8, concat(range, guid, dwords(2, 3), moniker, dwords(target.length + 2), target, zero));
      } else { await this.context.diagnostic?.({ code: "biff-loss-warning", severity: "warning", message: `Unsupported Excel BIFF hyperlink type: ${type}` }); continue; }
      if (link.attributes.tip !== undefined) await output.record(0x800, concat(words(0x800), range,
        biffString(link.attributes.tip, 8, this.context).subarray(3), zero));
    }
  }
  private async legacyComments(output: BiffRecordOutput, sheet: Sheet): Promise<void> {
    for (const comment of this.comments.get(sheet)!) {
      this.charge(); const pos = parseA1(comment.attributes.ObjectBound?.split(":")[0] ?? "A1");
      if (!pos || pos.row >= this.maxRows || pos.column >= 256) continue;
      const text = biffString(comment.attributes.Text ?? "", 7, this.context).subarray(2);
      for (let at = 0; at < text.length; at += 2048) await output.record(0x1c,
        concat(words(at ? 0xffff : pos.row, at ? 0 : pos.column, at ? Math.min(2048, text.length - at) : text.length), text.subarray(at, at + 2048)));
    }
  }
  private async drawComments(output: BiffRecordOutput, sheet: Sheet): Promise<void> {
    const comments = this.comments.get(sheet)!; if (!comments.length) return;
    const group = this.book.sheets.filter(s => this.comments.get(s)!.length).indexOf(sheet) + 1, base = group * 1024;
    const shapes = comments.map((comment, index) => {
      const pos = parseA1(comment.attributes.ObjectBound?.split(":")[0] ?? "A1");
      if (!pos) throw new SsconvertError("unsupported-feature", "Invalid Excel comment anchor");
      const anchor = words(0, Math.min(pos.column + 1, 255), 512, Math.max(0, pos.row - 1), 128, Math.min(pos.column + 3, 255), 512, Math.min(pos.row + 3, this.maxRows - 1), 128);
      const body = concat(escher(0xf00a, 202, 2, dwords(base + index + 1, 0xa00)), escher(0xf010, 0, 0, anchor), escher(0xf011, 0, 0, new Uint8Array()));
      const shape = escher(0xf004, 0, 15, body); new DataView(shape.buffer).setUint32(4, body.length + 8, true); return { comment, pos, shape };
    });
    const root = escher(0xf004, 0, 15, concat(escher(0xf009, 0, 1, new Uint8Array(16)), escher(0xf00a, 0, 2, dwords(base, 5))));
    const shapeBytes = shapes.reduce((sum, shape) => sum + shape.shape.length + 8, 0);
    const dg = escher(0xf008, group, 0, dwords(shapes.length + 1, base + shapes.length));
    const containers = concat(words(15, 0xf002), dwords(dg.length + 8 + root.length + shapeBytes), dg,
      words(15, 0xf003), dwords(root.length + shapeBytes), root);
    for (const [index, { comment, pos, shape }] of shapes.entries()) {
      this.charge(); await output.record(0xec, index ? shape : concat(containers, shape));
      const common = new Uint8Array(22); common.set(words(0x15, 18, 25, index + 1, 0x4011));
      const note = new Uint8Array(26); note.set(words(0xd, 22)); await output.record(0x5d, concat(common, note, words(0, 0)));
      await output.record(0xec, escher(0xf00d, 0, 0, new Uint8Array()));
      const text = biffString(comment.attributes.Text || " ", 8, this.context), txo = new Uint8Array(18); txo.set(words(0x212));
      new DataView(txo.buffer).setUint16(10, (text.length - 3) / 2, true); new DataView(txo.buffer).setUint16(12, 16, true); await output.record(0x1b6, txo);
      for (let at = 3; at < text.length; at += 8222) await output.record(0x3c, concat(new Uint8Array([1]), text.subarray(at, at + 8222)));
      const runs = new Uint8Array(16); new DataView(runs.buffer).setUint16(8, (text.length - 3) / 2, true); await output.record(0x3c, runs);
      await output.record(0x1c, concat(words(pos.row, pos.column, 0, index + 1), biffString(comment.attributes.Author ?? "", 8, this.context), new Uint8Array([0])));
    }
  }
}
