import { formatA1, type Cell, type CellValue, type Sheet, type Workbook } from "@poe-code/spreadsheet-ast";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { gnode } from "./xlsx-metadata.js";
import { xlsxBuiltinFormats } from "./xlsx-styles.js";

interface BinaryPackage {
  binary(name: string): Promise<Uint8Array>;
  relations(name: string): Promise<readonly { id: string; type: string; target: string; external: boolean }[]>;
  charge(amount: number): void;
}
const relationship = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const errors: Readonly<Record<number, string>> = { 0: "#NULL!", 7: "#DIV/0!", 15: "#VALUE!", 23: "#REF!", 29: "#NAME?", 36: "#NUM!", 42: "#N/A", 43: "#GETTING_DATA" };
function invalid(message: string): never { throw new SsconvertError("io", `E Invalid XLSB: ${message}`); }
function unsupported(message: string): never { throw new SsconvertError("unsupported-feature", `Unsupported XLSB ${message}`); }
function limit(message: string): never { throw new SsconvertError("resource-limit", `ssconvert XLSB ${message} limit exceeded`); }

// MS-XLSB records have a two-byte record ID and a four-byte base-128 length.
// Every payload read stays within its declared record, including string lengths.
class Binary {
  offset = 0;
  readonly view: DataView;
  constructor(readonly bytes: Uint8Array, readonly part: string) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  take(length: number): Uint8Array {
    if (length > this.bytes.length - this.offset) invalid(`truncated binary record in ${this.part}`);
    const result = this.bytes.subarray(this.offset, this.offset + length); this.offset += length; return result;
  }
  uint(size: 1 | 2 | 4): number {
    const offset = this.offset; this.take(size);
    return size === 1 ? this.view.getUint8(offset) : size === 2 ? this.view.getUint16(offset, true) : this.view.getUint32(offset, true);
  }
  number(): number {
    const offset = this.offset; this.take(8); const result = this.view.getFloat64(offset, true);
    if (!Number.isFinite(result)) invalid(`nonfinite number in ${this.part}`); return result;
  }
  string(chargeText: (length: number) => void, nullable = false): string {
    const length = this.uint(4);
    if (nullable && length === 0xffffffff) return "";
    chargeText(length * 2);
    return new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true }).decode(this.take(length * 2));
  }
}

function formula(data: Binary, charge: (amount: number) => void, chargeText: (length: number) => void): string {
  data.take(2); // grbit flags preceding CellParsedFormula
  const tokens = new Binary(data.take(data.uint(4)), data.part);
  const extra = data.uint(4);
  if (extra) unsupported(`formula auxiliary data in ${data.part}`);
  const stack: string[] = [];
  const pop = () => stack.pop() ?? invalid(`formula stack underflow in ${data.part}`);
  const reference = (row: number, column: number) => {
    if (row >= 1048576) invalid(`formula row in ${data.part}`);
    const address = formatA1(row, column & 0x3fff);
    let split = 0; while (address[split]! >= "A" && address[split]! <= "Z") split++;
    return (column & 0x4000 ? "" : "$") + address.slice(0, split) + (column & 0x8000 ? "" : "$") + address.slice(split);
  };
  const operators: Readonly<Record<number, string>> = { 3: "+", 4: "-", 5: "*", 6: "/", 7: "^", 8: "&", 9: "<", 10: "<=", 11: "=", 12: ">=", 13: ">", 14: "<>" };
  while (tokens.offset < tokens.bytes.length) {
    charge(1);
    const raw = tokens.uint(1), token = raw >= 0x20 ? (raw & 0x1f) | 0x20 : raw;
    let text: string;
    if (operators[token]) { const right = pop(), left = pop(); text = `(${left}${operators[token]}${right})`; }
    else if (token === 0x1e) text = String(tokens.uint(2));
    else if (token === 0x1f) text = String(tokens.number());
    else if (token === 0x1d) text = tokens.uint(1) ? "TRUE" : "FALSE";
    else if (token === 0x1c) text = errors[tokens.uint(1)] ?? invalid("formula error code");
    else if (token === 0x17) {
      const length = tokens.uint(2); chargeText(length * 2);
      text = '"' + new TextDecoder("utf-16le", { fatal: true }).decode(tokens.take(length * 2)).split('"').join('""') + '"';
    } else if (token === 0x24) text = reference(tokens.uint(4), tokens.uint(2));
    else if (token === 0x25) {
      const first = tokens.uint(4), last = tokens.uint(4);
      text = reference(first, tokens.uint(2)) + ":" + reference(last, tokens.uint(2));
    } else if (token === 0x19) {
      const flags = tokens.uint(1); tokens.uint(2);
      if (flags === 0x10) text = `SUM(${pop()})`;
      else if (flags === 0 || flags === 1) continue;
      else unsupported(`formula attribute 0x${flags.toString(16)} in ${data.part}`);
    } else if (token === 0x12 || token === 0x13) text = `(${token === 0x12 ? "+" : "-"}${pop()})`;
    else if (token === 0x14) text = `(${pop()}%)`;
    else if (token === 0x15) text = `(${pop()})`;
    else if (token === 0x16) text = "";
    else unsupported(`formula token 0x${raw.toString(16)} in ${data.part}`);
    charge(text.length); chargeText(text.length * 2); stack.push(text);
  }
  if (stack.length !== 1) invalid(`formula stack in ${data.part}`);
  return "=" + stack[0]!;
}

/** Import BIFF12 values without treating binary workbook members as XML. */
export async function readXlsb(opc: BinaryPackage, workbookPath: string, context: CapabilityContext): Promise<Workbook> {
  let nodes = 0, textBytes = 0, cellCount = 0;
  const chargeText = (length: number) => {
    if (length > (context.limits.workbookTextBytes ?? context.limits.inputBytes) - textBytes) limit("text");
    textBytes += length;
  };
  const warned = new Set<string>();
  async function warning(id: number, part: string, detail = "metadata is not preserved") {
    const key = part + ":" + id;
    if (warned.has(key)) return; warned.add(key);
    await context.diagnostic?.({ code: "xlsb-unsupported-record", severity: "warning",
      message: `XLSB binary record 0x${id.toString(16)} in ${part}: ${detail}` });
  }
  async function* records(part: string) {
    const source = new Binary(await opc.binary(part), part);
    while (source.offset < source.bytes.length) {
      opc.charge(1);
      if (++nodes > (context.limits.workbookNodes ?? Infinity)) limit("records");
      let id = source.uint(1);
      if (id & 0x80) { const next = source.uint(1); if (next & 0x80) invalid(`record ID in ${part}`); id = (id & 0x7f) | (next << 7); }
      let size = 0;
      for (let shift = 0; ; shift += 7) {
        const next = source.uint(1); size += (next & 0x7f) * 2 ** shift;
        if (!(next & 0x80)) break;
        if (shift === 21) invalid(`record length in ${part}`);
      }
      yield { id, data: new Binary(source.take(size), part) };
      if (nodes % 256 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); context.signal.throwIfAborted(); }
    }
  }
  // These records delimit collections or store application/version/cache hints.
  const structural = new Set([0x80, 0x81, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a,
    0x8f, 0x90, 0x91, 0x92, 0x94, 0x98, 0x9b, 0x9f, 0xa0, 0x116, 0x117, 0x186, 0x187,
    0x161, 0x162, 0x165, 0x166, 0x1f9, 0x1fa, 0x1fc, 0x1fd, 0x25b, 0x25c, 0x263, 0x264, 0x265, 0x266, 0x267, 0x268,
    0x269, 0x26a, 0x26b, 0x26c, 0x272, 0x273, 0x288, 0x28a, 0x400]);
  // Known formatting/view records are lossy, with explicit per-part diagnostics.
  const metadata = new Set([0x2b, 0x2d, 0x2e, 0x30, 0x3c, 0x93, 0x9d, 0x9e, 0x16a, 0x1dc, 0x1dd, 0x1de, 0x1e5, 0x217, 0x289]);
  const bundles: { id: string; name: string; relation: string; visibility: "visible" | "hidden" | "very-hidden" }[] = [];
  const names = new Set<string>(); let date1904 = false;
  // FRT and alternate-content records are optional extensions. Keep their loss
  // visible, while unknown records outside an extension fail instead of dropping data.
  async function* supported(part: string, begin: number) {
    const extensions: number[] = []; let started = false, closed = false;
    for await (const record of records(part)) {
      if (closed) invalid(`records after end of ${part}`);
      if (!started) {
        if (record.id !== begin) invalid(`missing opening binary record in ${part}`);
        started = true;
      } else if (record.id === begin) invalid(`duplicate opening binary record in ${part}`);
      if (record.id === begin + 1 && !extensions.length) closed = true;
      if (record.id === 0x23 || record.id === 0x25) { extensions.push(record.id); continue; }
      if (record.id === 0x24 || record.id === 0x26) {
        if (extensions.pop() !== record.id - 1) invalid(`extension nesting in ${part}`); continue;
      }
      if (extensions.length) { await warning(record.id, part); continue; }
      yield record;
    }
    if (extensions.length) invalid(`unclosed extension in ${part}`);
    if (!closed) invalid(`missing closing binary record in ${part}`);
  }
  async function unknown(id: number, part: string) {
    if (structural.has(id)) return;
    if (metadata.has(id)) return warning(id, part);
    unsupported(`binary record 0x${id.toString(16)} in ${part}`);
  }
  for await (const { id, data } of supported(workbookPath, 0x83)) {
    if (id === 0x99) date1904 = !!(data.uint(4) & 1);
    else if (id === 0x9c) {
      if (bundles.length >= context.limits.sheets) limit("sheets");
      const state = data.uint(4), sheetId = String(data.uint(4));
      const relation = data.string(chargeText, true), name = data.string(chargeText);
      if (!name || names.has(foldSheetName(name)) || bundles.some(sheet => sheet.id === sheetId) || state > 2) invalid("worksheet identity");
      names.add(foldSheetName(name)); bundles.push({ id: sheetId, name, relation, visibility: state === 0 ? "visible" : state === 1 ? "hidden" : "very-hidden" });
    } else await unknown(id, workbookPath);
  }
  if (!bundles.length) invalid("no worksheets");
  const relations = await opc.relations(workbookPath);
  const related = (type: string) => {
    const relation = relations.find(item => item.type === relationship + type);
    if (relation?.external) invalid(`external ${type} part`); return relation?.target;
  };
  for (const relation of relations) {
    if (relation.type.endsWith("/powerPivotData") || relation.type.endsWith("/externalLink")) unsupported(`relationship ${relation.type} in ${workbookPath}`);
  }
  const strings: string[] = [], formats = new Map<number, string>(), styles: number[] = [];
  const stringPath = related("sharedStrings");
  if (stringPath) for await (const { id, data } of supported(stringPath, 0x9f)) {
    if (id === 0x13) {
      const flags = data.uint(1); strings.push(data.string(chargeText));
      if (flags) await warning(id, stringPath, "rich-text formatting is not preserved; text is retained");
    } else await unknown(id, stringPath);
  }
  const stylePath = related("styles"); let cellStyles = false;
  if (stylePath) for await (const { id, data } of supported(stylePath, 0x116)) {
    if (id === 0x269) cellStyles = true;
    else if (id === 0x26a) cellStyles = false;
    else if (id === 0x2c) formats.set(data.uint(2), data.string(chargeText));
    else if (id === 0x2f) { data.uint(2); const format = data.uint(2); if (cellStyles) styles.push(format); }
    else await unknown(id, stylePath);
  }
  const sheets: Sheet[] = [];
  for (const bundle of bundles) {
    const relation = relations.find(item => item.id === bundle.relation);
    if (!relation || relation.external) invalid(`missing worksheet relationship ${bundle.relation}`);
    if (relation.type !== relationship + "worksheet") unsupported(`sheet type ${relation.type}`);
    const part = relation.target, cells: Cell[] = [], positions = new Map<number, number>();
    const sheetRelations = await opc.relations(part);
    let row = -1, column = -1;
    for await (const { id, data } of supported(part, 0x81)) {
      if (id === 0) { row = data.uint(4); column = -1; if (row >= 1048576) invalid(`row in ${part}`); }
      else if (id >= 1 && id <= 0x12) {
        const short = id >= 0xc, kind = short ? id - 0xb : id;
        column = short ? column + 1 : data.uint(4);
        if (row < 0 || column >= 16384) invalid(`cell coordinate in ${part}`);
        if (++cellCount > context.limits.cells) limit("cells");
        const style = data.uint(4) & 0xffffff;
        let value: CellValue;
        if (kind === 1) value = { kind: "blank" };
        else if (kind === 2) {
          const rk = data.uint(4); let number: number;
          if (rk & 2) number = rk >> 2;
          else { const bytes = new DataView(new ArrayBuffer(8)); bytes.setUint32(4, rk & 0xfffffffc, true); number = bytes.getFloat64(0, true); }
          if (rk & 1) number /= 100;
          if (!Number.isFinite(number)) invalid(`RK number in ${part}`);
          value = { kind: "number", value: number };
        } else if (kind === 3 || kind === 0xb) value = { kind: "error", value: errors[data.uint(1)] ?? invalid(`error code in ${part}`) };
        else if (kind === 4 || kind === 0xa) value = { kind: "boolean", value: !!data.uint(1) };
        else if (kind === 5 || kind === 9) value = { kind: "number", value: data.number() };
        else if (kind === 6 || kind === 8) value = { kind: "string", value: data.string(chargeText) };
        else value = { kind: "string", value: strings[data.uint(4)] ?? invalid(`shared-string index in ${part}`) };
        const formatId = styles[style];
        if (formatId === undefined && (style !== 0 || styles.length)) invalid(`cell style ${style} in ${part}`);
        const format = formatId === undefined ? undefined : formats.get(formatId) ?? xlsxBuiltinFormats[formatId];
        if (formatId !== undefined && format === undefined) unsupported(`number format ${formatId} in ${part}`);
        const cell: Cell = { row, column, value, ...(format === undefined ? {} : { format }),
          ...(!short && id >= 8 ? { formula: formula(data, opc.charge, chargeText) } : {}) };
        const key = row * 16384 + column, previous = positions.get(key);
        if (previous === undefined) { positions.set(key, cells.length); cells.push(cell); } else cells[previous] = cell;
      } else if (id === 0x1ee) {
        const firstRow = data.uint(4), lastRow = data.uint(4), firstColumn = data.uint(4), lastColumn = data.uint(4);
        if (firstRow > lastRow || firstColumn > lastColumn || lastRow >= 1048576 || lastColumn >= 16384) invalid(`hyperlink range in ${part}`);
        const relId = data.string(chargeText, true), location = data.string(chargeText), tip = data.string(chargeText); data.string(chargeText);
        const link = sheetRelations.find(item => item.id === relId && item.type === relationship + "hyperlink");
        if (relId && !link) invalid(`hyperlink relationship ${relId} in ${part}`);
        const target = link?.external ? link.target + (location ? "#" + location : "") : location || link?.target.slice(1);
        if (!target || link && !link.external && !link.target.startsWith("#")) unsupported(`hyperlink target in ${part}`);
        const type = !link?.external ? "GnmHLinkCurWB" : target.startsWith("mailto:") ? "GnmHLinkEMail" : target.startsWith("http:") || target.startsWith("https:") ? "GnmHLinkURL" : "GnmHLinkExternal";
        const count = (lastRow - firstRow + 1) * (lastColumn - firstColumn + 1); opc.charge(count);
        if (count > context.limits.cells) limit("hyperlink cells");
        for (let r = firstRow; r <= lastRow; r++) for (let c = firstColumn; c <= lastColumn; c++) {
          const key = r * 16384 + c; let index = positions.get(key);
          if (index === undefined) {
            if (++cellCount > context.limits.cells) limit("cells");
            index = cells.length; positions.set(key, index); cells.push({ row: r, column: c, value: { kind: "blank" } });
          }
          cells[index] = { ...cells[index]!, style: { gnumeric: gnode("Style", {}, [gnode("HyperLink", { type, target, tip })]) } };
        }
      } else await unknown(id, part);
    }
    sheets.push({ id: bundle.id, name: bundle.name, visibility: bundle.visibility, cells, size: { rows: 1048576, columns: 16384 } });
  }
  return { sheets, dateSystem: date1904 ? "1904" : "1900" };
}
