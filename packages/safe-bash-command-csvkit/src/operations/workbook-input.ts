import { formatA1, parseA1, isSsconvertError } from '@poe-code/spreadsheet-ast';
import { readCachedBiff } from '@poe-code/spreadsheet-format-xls/cached';
import type { CsvkitWorkbook, CsvkitWorkbookCell } from '../workbook.js';
import { createZipCodec, CodecError } from '@poe-code/office-package';
import { readCachedXlsx, CachedXlsxError } from '@poe-code/xlsx-ast';
import type { Runtime } from '../runtime.js';
import { CsvkitBlocked, CsvkitDiagnostic } from '../errors.js';
import { repr, integer } from '../cli/lexical.js';
import { bytesRepr } from '../python-text.js';
import { decimalZeroes } from '../unicode-profile.js';
import { nondecimalDigits } from './workbook-digit-profile.js';
import { inputTable, csvifiedRow } from './input-table.js';
import { floatText } from './json-table.js';
import { defaultHeaders, normalizeHeaders } from '../table/headers.js';
import type { TypedTable } from '../table/index.js';
import { castValue, type TableInputValue } from '../table/types.js';
import { writeCsvRow } from '../csv.js';
import { pathExtension } from '../io/index.js';
import { legacyWorkbookDateFormat, workbookNumberFormats } from './workbook-formats.js';

// Public raw workbook coordinates are bounded by invocation limits, not a fixed sheet edition.
const workbookAddressBounds = { rows: Number.MAX_SAFE_INTEGER, columns: Number.MAX_SAFE_INTEGER };

/** Buffer only workbook input, which the reference library also requires. */
export class WorkbookInput {
  #stdin: Uint8Array | undefined;
  #date1904 = false;
  #isoDates: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map();
  constructor(readonly runtime: Runtime, readonly format: 'xls' | 'xlsx') {}
  async open(namesOnly = false): Promise<CsvkitWorkbook> {
    const r = this.runtime;
    const streamed = !r.options.input_path || r.options.input_path === '-';
    let bytes = streamed ? this.#stdin : undefined;
    if (!bytes) {
      const chunks: Uint8Array[] = []; let size = 0;
      for await (const chunk of r.bytes()) { size += chunk.length; chunks.push(chunk); }
      r.retain(size); bytes = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      if (streamed) this.#stdin = bytes;
    }
    r.step();
    if (this.format === 'xlsx') {
      if (bytes.length < 22 || bytes[0] !== 80 || bytes[1] !== 75) throw new CsvkitDiagnostic('BadZipFile: File is not a zip file');
      const l = r.context.limits;
      try {
        const codec = createZipCodec(undefined, { zip64: true });
        const limits = {
          maxArchiveBytes: l.maxInputBytes, maxEntryBytes: l.maxInflatedBytes, maxTotalBytes: l.maxInflatedBytes,
          maxMembers: l.maxArchiveMembers, maxPathBytes: l.maxInputBytes, maxDepth: l.maxNestingDepth,
          maxPaxBytes: l.maxInputBytes, maxTextBytes: l.maxInflatedBytes, chunkSize: 65536
        };
        const zip = await codec.readZipArchive(bytes, limits, r.context.signal);
        for (const entry of zip.entries) {
          try {
            for await (const ignoredChunk of codec.decodeZipEntry(entry, limits, r.context.signal)) { r.step(); }
          } catch (failure) {
            r.context.signal.throwIfAborted();
            if (failure instanceof CodecError && failure.message === 'ZIP CRC32 mismatch')
              throw new CsvkitDiagnostic(`BadZipFile: Bad CRC-32 for file ${repr(entry.name)}`);
            throw failure;
          }
        }
        r.retain(zip.entries.reduce((sum, entry) => sum + entry.size, 0));
        const cached = await readCachedXlsx({ archive: zip, codec, limits, signal: r.context.signal,
          maxXmlNodes: l.maxWork, work: r.step, retain: bytes => r.retain(bytes), namesOnly });
        if (cached.sheets.length > l.maxArchiveMembers) throw new CsvkitBlocked('workbook sheet budget exceeded');
        const sheets: Record<string, Record<string, unknown>> = Object.create(null);
        const isoDates = new Map<string, ReadonlyMap<string, string>>();
        for (const sheet of cached.sheets) {
          r.step(); r.retain(128 + sheet.name.length * 2);
          const cells: Record<string, unknown> = Object.create(null), dates = new Map<string, string>();
          let maxRow = -1, maxColumn = -1;
          for (const cell of sheet.cells) {
            r.step(); r.retain(128);
            const address = formatA1(cell.row, cell.column, workbookAddressBounds);
            maxRow = Math.max(maxRow, cell.row); maxColumn = Math.max(maxColumn, cell.column);
            cells[address] = { t: cell.type, v: cell.value, z: cell.format, ...(cell.rawValue === undefined ? {} : { rawValue: cell.rawValue }), ...(cell.type === 'e' ? { w: String(cell.value) } : {}) };
            if (cell.type === 'd' && typeof cell.value === 'string') dates.set(address, cell.value);
          }
          const reset = r.options.reset_dimensions || r.options.reset_dimensions === null &&
            (sheet.dimension === 'A1' || sheet.dimension === 'A1:A1');
          const range = !reset && sheet.dimension ? sheet.dimension : maxRow < 0 ? undefined : `A1:${formatA1(maxRow, maxColumn, workbookAddressBounds)}`;
          if (range !== undefined) cells['!ref'] = range;
          sheets[sheet.name] = cells; isoDates.set(sheet.name, dates);
        }
        if (!namesOnly) this.#isoDates = isoDates;
        return { SheetNames: cached.sheets.map(sheet => sheet.name), Sheets: sheets,
          Workbook: { WBProps: { date1904: cached.date1904 }, WBView: [{ activeTab: cached.activeTab }] } };
      } catch (failure) {
        r.context.signal.throwIfAborted();
        if (failure instanceof CodecError) throw new CsvkitBlocked(`XLSX ZIP validation: ${failure.message}`);
        if (failure instanceof CachedXlsxError) {
          if (failure.code === 'missing-content-types') throw new CsvkitDiagnostic(`KeyError: "There is no item named '[Content_Types].xml' in the archive"`);
          if (failure.code === 'missing-workbook') throw new CsvkitDiagnostic('OSError: File contains no valid workbook part');
          if (failure.code === 'invalid' && failure.message === 'invalid shared string index')
            throw new CsvkitDiagnostic('IndexError: list index out of range');
          throw new CsvkitBlocked(`in2csv xlsx parser: ${failure.message}`);
        }
        if (failure instanceof SyntaxError) throw new CsvkitBlocked(`XLSX ISO metadata XML: ${failure.message}`);
        throw failure;
      }
    } else if (!((bytes[0] === 208 && bytes[1] === 207) || (bytes[0] === 9 && [0, 2, 4, 8].includes(bytes[1]!)))) {
      if (!bytes.length) throw new CsvkitDiagnostic('TypeError: expected str, bytes or os.PathLike object, not NoneType');
      // xlrd inspects ZIP containers before attempting BIFF. Keep that unqualified
      // path separate from its measured invalid-BOF byte diagnostic.
      if (bytes[0] === 80 && bytes[1] === 75) throw new CsvkitBlocked('XLS non-OLE/non-BIFF input');
      const detail = bytes.length < 2 ? 'Expected BOF record; met end of file'
        : `Expected BOF record; found ${bytesRepr(bytes.subarray(0, 8))}`;
      throw new CsvkitDiagnostic(`XLRDError: Unsupported format, or corrupt file: ${detail}`);
    }
    try {
      const limits = r.context.limits;
      const cached = readCachedBiff(bytes, { signal: r.context.signal, work: r.step, retain: bytes => r.retain(bytes), namesOnly,
        limits: { inputBytes: limits.maxInputBytes, workbookNodes: limits.maxWork, workbookTextBytes: limits.maxRetainedBytes,
          cells: limits.maxWork, sheets: limits.maxArchiveMembers },
        ...(r.options.encoding_xls ? { encoding: () => xlsCodepage(String(r.options.encoding_xls)) } : {}) });
      const sheets: Record<string, Record<string, unknown>> = Object.create(null);
      for (const sheet of cached.sheets) {
        r.step(); r.retain(128 + sheet.name.length * 2);
        const cells: Record<string, unknown> = Object.create(null);
        let maxRow = -1, maxColumn = -1;
        for (const cell of sheet.cells) {
          r.step(); r.retain(128);
          cells[formatA1(cell.row, cell.column, workbookAddressBounds)] = { t: cell.type, v: cell.value, z: cell.format };
          maxRow = Math.max(maxRow, cell.row); maxColumn = Math.max(maxColumn, cell.column);
        }
        if (maxRow >= 0) cells['!ref'] = `A1:${formatA1(maxRow, maxColumn, workbookAddressBounds)}`;
        sheets[sheet.name] = cells;
      }
      return { SheetNames: cached.sheets.map(sheet => sheet.name), Sheets: sheets, Workbook: { WBProps: { date1904: cached.date1904 } } };
    } catch (failure) {
      r.context.signal.throwIfAborted();
      if (failure instanceof CsvkitDiagnostic) throw failure;
      if (isSsconvertError(failure) && failure.code === 'unsupported-feature' && failure.message === 'Workbook is encrypted')
        throw new CsvkitDiagnostic('XLRDError: Workbook is encrypted');
      throw new CsvkitBlocked(`in2csv ${this.format} parser: ${failure instanceof Error ? failure.message : String(failure)}`);
    }
  }
  async table(book: CsvkitWorkbook, selection: string | number | null): Promise<readonly [string, TypedTable]> {
    const r = this.runtime;
    this.#date1904 = Boolean(book.Workbook?.WBProps?.date1904);
    const active = this.format === 'xls' ? 0 : Number(book.Workbook?.WBView?.[0]?.activeTab ?? 0);
    const name = typeof selection === 'string' ? selection : book.SheetNames[selection ?? active];
    if (name === undefined || !book.Sheets[name]) {
      if (typeof selection === 'number') throw new CsvkitDiagnostic('IndexError: list index out of range');
      if (this.format === 'xls') throw new CsvkitDiagnostic(`XLRDError: No sheet named <${repr(String(selection))}>`);
      throw new CsvkitDiagnostic(`KeyError: ${repr(`Worksheet ${selection} does not exist.`)}`);
    }
    const sheet = book.Sheets[name]!;
    const isoDates = this.#isoDates.get(name);
    const reference = sheet['!ref'];
    const rangeEnd = reference ? parseA1(reference.slice(reference.lastIndexOf(':') + 1), workbookAddressBounds) : undefined;
    const width = rangeEnd ? rangeEnd.column + 1 : 0;
    const end = rangeEnd ? rangeEnd.row + 1 : 0;
    if (width > r.context.limits.maxColumns || end > r.context.limits.maxRows) throw new CsvkitBlocked('workbook dimensions exceed row/column budget');
    const start = Math.max(0, Number(r.options.skip_lines));
    if (this.format === 'xlsx' && start >= end) return [name, inputTable(r, [], [])];
    const headers = r.options.no_header_row ? defaultHeaders(width) : await normalizeHeaders(Array.from({ length: width }, (_, column) => {
      const address = formatA1(start, column, workbookAddressBounds);
      const cell = sheet[address] as CsvkitWorkbookCell | undefined;
      return this.cell(cell, true, false, isoDates?.get(address)) ?? '';
    }), r);
    const mixedColumns = new Set<number>();
    if (this.format === 'xls') {
      for (let column = 0; column < width; column++) {
        const types = new Set<string>();
        for (let row = start + (r.options.no_header_row ? 0 : 1); row < end; row++) {
          r.step();
          const cell = sheet[formatA1(row, column, workbookAddressBounds)] as CsvkitWorkbookCell | undefined;
          if (cell && cell.v !== undefined && cell.v !== null && cell.t !== 'z') {
            const format = typeof cell.z === 'number' ? workbookNumberFormats[cell.z] : cell.z;
            types.add(cell.t === 'n' && format && legacyWorkbookDateFormat(format, r.step) ? 'date' : cell.t);
          }
        }
        if (types.size > 1) mixedColumns.add(column);
      }
    }
    const rows: TableInputValue[][] = [];
    const timeColumns = new Set<number>();
    for (let row = start + (r.options.no_header_row ? 0 : 1); row < end; row++) {
      r.step(); r.retain(64 + width * 64);
      const cells = Array.from({ length: width }, (_, column): TableInputValue => {
        const address = formatA1(row, column, workbookAddressBounds);
        r.step();
        const cell = sheet[address] as CsvkitWorkbookCell | undefined;
        const value = this.cell(cell, false, mixedColumns.has(column), isoDates?.get(address));
        const format = typeof cell?.z === 'number' ? workbookNumberFormats[cell.z] : cell?.z;
        // Python time objects fall through Agate's inference to Text. Their
        // string representations would instead be inferred as TimeDelta.
        if (this.format === 'xlsx' && value?.[2] === ':' &&
          (isoDates?.has(address) || (cell?.t === 'n' && !xlsxElapsedFormat(format ?? 'General')))) timeColumns.add(column);
        if (this.format === 'xlsx' && value && value[4] === '-' && value[7] === '-' &&
          (isoDates?.has(address) || (cell?.t === 'n' && format && xlsxDateFormat(format, r) && !xlsxElapsedFormat(format)))) {
          return { kind: value.length === 10 ? 'date' : 'datetime', value };
        }
        if (this.format === 'xlsx' && cell?.t === 'n' && typeof cell.v === 'number' && value !== null &&
          !xlsxDateFormat(format ?? 'General', r)) return { kind: 'decimal', value };
        return value;
      });
      r.admitRecord({ cells: cells.map(value => typeof value === 'object' && value !== null ? value.value : value ?? ''), line: row + 1 }); rows.push(cells);
    }
    const table = inputTable(r, headers, rows);
    if (!timeColumns.size || r.options.no_inference) return [name, table];
    const textOptions = { blanks: Boolean(r.options.blanks), nullValues: (r.options.null_values ?? []) as readonly string[] };
    return [name, {
      ...table,
      columns: table.columns.map((column, index) => timeColumns.has(index) ? { ...column, type: 'Text' } : column),
      rows: table.rows.map((row, index) => row.map((value, column) => timeColumns.has(column) ? castValue('Text', rows[index]![column]!, textOptions, r.step) : value))
    }];
  }
  cell(cell: CsvkitWorkbookCell | undefined, header = false, mixed = false, isoValue?: string): string | null {
    const format = typeof cell?.z === 'number' ? workbookNumberFormats[cell.z] : cell?.z;
    if (isoValue !== undefined) return workbookIsoValue(isoValue, header, format ?? 'General');
    if (!cell || cell.t === 'z' || cell.v === undefined || cell.v === null) return null;
    const value = cell.v;
    if (typeof value === 'number' && format && (this.format === 'xlsx' ? xlsxDateFormat(format, this.runtime) : legacyWorkbookDateFormat(format, this.runtime.step)) && !mixed && !(header && this.format === 'xls')) {
      return workbookDate(value, format, this.#date1904, header, this.format);
    }
    if (value instanceof Date) {
      throw new CsvkitBlocked('unexpected workbook reader Date object with raw-cell mode');
    }
    if (cell.t === 'e') return this.format === 'xls' ? String(value) : (cell.w ?? String(value));
    if (typeof value === 'boolean') return (header || mixed) && this.format === 'xls' ? String(Number(value)) : value ? 'True' : 'False';
    if (typeof value === 'number' && this.format === 'xls' && Number.isInteger(value)) return String(value) + '.0';
    if (typeof value === 'number' && this.format === 'xlsx' && cell.rawValue !== undefined) {
      // openpyxl chooses float versus int from the stored token, not its magnitude.
      return ['.', 'e', 'E'].some(char => cell.rawValue!.includes(char))
        ? floatText(value) : BigInt(cell.rawValue).toString();
    }
    return String(value);
  }
  async writeSheets(): Promise<void> {
    const r = this.runtime;
    const book = await this.open();
    const requested = String(r.options.write_sheets);
    const selections = requested === '-' ? (await this.open(true)).SheetNames : requested.split(',').map(value => {
      const numeric = value.length > 0 && Array.from(value).every(char => {
        const code = char.codePointAt(0)!;
        return decimalZeroes.some(zero => code >= zero && code < zero + 10) || nondecimalDigits.some(([low, high]) => code >= low && code <= high);
      });
      if (!numeric) return value;
      const index = integer(value);
      if (index === undefined) throw new CsvkitDiagnostic(`ValueError: invalid literal for int() with base 10: ${repr(value)}`);
      if (BigInt(index) > 9223372036854775807n) throw new CsvkitDiagnostic("IndexError: cannot fit 'int' into an index-sized integer");
      return Number(index);
    });
    const tables = new Map<string, TypedTable>();
    for (const selection of selections) { const [name, table] = await this.table(book, selection); tables.set(name, table); }
    const path = r.options.input_path as string | null;
    const base = !path || path === '-' ? 'stdin' : path.slice(0, path.length - pathExtension(path).length);
    let index = 0;
    for (const [name, table] of tables) {
      const filename = `${base}_${r.options.use_sheet_names ? name : index}.csv`; index++;
      const rows = function* () {
        const records = [table.headers, ...table.rows.map(csvifiedRow)];
        for (const [line, row] of records.entries()) {
          r.step(); const cells = r.options.line_numbers ? [line === 0 ? 'line_number' : line, ...row] : row;
          const next = writeCsvRow(cells); r.retain(next.length * 2); yield next;
        }
      };
      // Side files use the reference locale's UTF-8 text opening, independently of -e/BOM.
      await r.writeSideFile(filename, rows());
    }
  }
}
function workbookIsoValue(value: string, header: boolean, format: string): string {
  const raw = value.endsWith('Z') ? value.slice(0, -1) : value;
  const datetime = raw.includes('T');
  const [date, clock] = datetime ? raw.split('T') : raw.includes(':') ? ['', raw] : [raw, ''];
  if (!clock) return date!;
  const [time, fraction = ''] = clock.split('.');
  const normalized = time!.split(':').length === 2 ? time + ':00' : time!;
  const micros = fraction.slice(0, 3).padEnd(6, '0');
  const suffix = micros === '000000' ? '' : '.' + micros;
  if (!datetime) return normalized + suffix;
  if (!header && date === '1904-01-01' && !format.includes('d') && !format.includes('y')) return normalized + suffix;
  if (!header && normalized === '00:00:00' && !suffix) return date!;
  return date + ' ' + normalized + suffix;
}
/** Native readers convert cached serials; displayed text and recalculation are irrelevant. */
function workbookDate(serial: number, format: string, date1904: boolean, header: boolean, kind: 'xls' | 'xlsx'): string | null {
  if (!Number.isFinite(serial)) throw new CsvkitBlocked('invalid workbook date');
  // openpyxl's timedelta classifier considers only the first format section,
  // just as its date classifier does. Later sections cannot change raw types.
  if (kind === 'xlsx' && xlsxElapsedFormat(format)) {
    // timedelta first rounds the cached day fraction to microseconds; openpyxl
    // then rounds those microseconds to milliseconds with Python's half-even rule.
    const milliseconds = roundEven(roundEven(serial * 86400000000) / 1000);
    const days = Math.floor(milliseconds / 86400000);
    const rest = milliseconds - days * 86400000;
    const clock = new Date(rest).toISOString();
    const seconds = `${Number(clock.slice(11, 13))}${clock.slice(13, 19)}`;
    const fraction = clock.slice(20, 23) === '000' ? '' : '.' + clock.slice(20, 23) + '000';
    return `${days ? `${days} day${Math.abs(days) === 1 ? '' : 's'}, ` : ''}${seconds}${fraction}`;
  }
  if (kind === 'xls' && serial === 0) return null;
  let days = Math.floor(serial);
  // Preserve openpyxl's multiplication order: combining the two factors
  // changes binary half ties (for example a cached positive 1.5 millisecond).
  let milliseconds = kind === 'xlsx' ? roundEven((serial - days) * 86400 * 1000) : Math.round((serial - days) * 86400000);
  if (milliseconds === 86400000) { milliseconds = 0; days++; }
  // openpyxl treats every nonnegative serial below one as a time, even date styles.
  const timeOnly = kind === 'xlsx' && serial >= 0 && serial < 1 && days === 0;
  if (!date1904 && serial > 0 && serial < 60) days++;
  const date = new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30) + days * 86400000 + milliseconds);
  if (!Number.isFinite(date.getTime())) throw new CsvkitBlocked('invalid workbook date');
  const iso = date.toISOString();
  const fraction = kind === 'xls' || iso.slice(20, 23) === '000' ? '' : '.' + iso.slice(20, 23) + '000';
  const time = iso.slice(11, 19) + fraction;
  // Agate's 1904-01-01 time normalization applies to the decoded date under
  // either workbook epoch, and its format check is intentionally case-sensitive.
  if (timeOnly || (!header && kind === 'xlsx' && iso.slice(0, 10) === '1904-01-01' && !format.includes('d') && !format.includes('y'))) return time;
  if (!header && milliseconds === 0) return iso.slice(0, 10);
  return iso.slice(0, 10) + ' ' + time;
}
function roundEven(value: number): number {
  const lower = Math.floor(value);
  const fraction = value - lower;
  return fraction < 0.5 || (fraction === 0.5 && lower % 2 === 0) ? lower : lower + 1;
}
function xlsxElapsedFormat(format: string): boolean {
  const lower = format.split(';', 1)[0]!.toLowerCase();
  return ['[h]', '[hh]', '[m]', '[mm]', '[s]', '[ss]'].some(token => lower.includes(token));
}
/** openpyxl ignores all but the first section and strips quoted/bracketed text.
 * Its date tokens differ from the workbook reader's Excel display classifier.
 */
function xlsxDateFormat(format: string, runtime: Runtime): boolean {
  const section = format.indexOf(';');
  const end = section < 0 ? format.length : section;
  let previous = '';
  for (let index = 0; index < end; index++) {
    runtime.step();
    const char = format[index]!;
    if (char === '"' || char === '[') {
      const close = char === '"' ? '"' : ']';
      let last = index + 1;
      while (last < end && format[last] !== close && !(char === '"' && format[last] === '\n')) { runtime.step(); last++; }
      if (last < end && format[last] === close) {
        const bracket = char === '[' ? format.slice(index + 1, last) : '';
        // openpyxl's stripping exceptions are deliberately case-sensitive.
        if (!['h', 'hh', 'm', 'mm', 's', 'ss'].includes(bracket)) { index = last; continue; }
      }
    }
    if ('dmhysDMHYS'.includes(char) && previous !== '_' && previous !== '\\') return true;
    previous = char;
  }
  return false;
}
function xlsCodepage(encoding: string): number {
  const names: Readonly<Record<string, number>> = { 'ascii': 20127, 'utf-8': 65001, 'utf8': 65001, 'latin1': 28591, 'latin-1': 28591, 'cp1252': 1252, 'windows-1252': 1252, 'cp437': 437, 'cp850': 850, 'cp932': 932 };
  const codepage = names[encoding.toLowerCase()];
  if (codepage === undefined) throw new CsvkitBlocked(`XLS encoding ${encoding}`);
  return codepage;
}
