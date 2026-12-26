import * as XLSX from '@e965/xlsx';
import { unzipSync } from 'fflate';
import { parquetMetadata, parquetReadObjects, parquetSchema, type Compressors } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import type { Arguments } from './argv.js';
import { Budget, XanError } from './budget.js';
import { cellText } from './cells.js';
import { cellValue } from './json-conversion.js';
import { parseSelection, resolveSelection } from './selector.js';

export async function readSpreadsheet(bytes: Uint8Array, args: Arguments, budget: Budget): Promise<string[][]> {
  // ZIP's central directory lets us admit the expanded workbook before the codec allocates it.
  if (bytes[0] === 80 && bytes[1] === 75) unzipSync(bytes, { filter(file) {
    budget.work(file.originalSize);
    budget.bound('maxInputBytes', file.originalSize);
    budget.hold(file.originalSize * 64);
    return false;
  } });
  const book = XLSX.read(bytes, { type: 'array', cellDates: true });
  if (args.options!.has('list-sheets')) return book.SheetNames.map(name => [name]);
  const index = Number(args.options!.get('sheet-index') ?? 0);
  if (!Number.isSafeInteger(index) || index < 0) throw new XanError('invalid --sheet-index');
  const name = args.options!.get('sheet-name') ?? book.SheetNames[index];
  const sheet = name === undefined ? undefined : book.Sheets[name];
  if (!sheet) throw new XanError('sheet not found');
  if (!sheet['!ref']) return [];
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const width = range.e.c - range.s.c + 1, height = range.e.r - range.s.r + 1;
  budget.bound('maxColumns', width);
  budget.bound('maxRecords', height);
  budget.hold(width * height * 64);
  const rows: string[][] = [];
  for (let row = range.s.r; row <= range.e.r; row++) {
    const values: string[] = [];
    for (let column = range.s.c; column <= range.e.c; column++) {
      budget.work();
      const cell = sheet[XLSX.utils.encode_cell({ r: row, c: column })] as XLSX.CellObject | undefined;
      const value = cell?.v;
      values.push(value instanceof Date ? value.toISOString().replace('T00:00:00.000Z', '') : cell?.t === 'e' ? cell.w ?? '#ERROR!' : cellValue(value));
    }
    rows.push(values);
    const cp = budget.checkpoint(); if (cp) await cp;
  }
  return rows;
}

function parquetTimestamp(value: bigint, submillisecondDigits: number): string {
  const scale = 10n ** BigInt(submillisecondDigits);
  // Keep the remainder positive so pre-epoch values use the containing millisecond.
  const fraction = (value % scale + scale) % scale;
  const date = new Date(Number((value - fraction) / scale)).toISOString();
  return fraction === 0n ? date : date.slice(0, -1) + fraction.toString().padStart(submillisecondDigits, '0') + 'Z';
}

export async function readParquet(bytes: Uint8Array, args: Arguments, budget: Budget): Promise<string[][]> {
  const metadata = parquetMetadata(bytes), schema = parquetSchema(metadata);
  let names = schema.children.map(column => column.element.name);
  budget.bound('maxColumns', names.length);
  const totalRows = Number(metadata.num_rows);
  budget.bound('maxRecords', totalRows);
  budget.hold(totalRows * names.length * 64);
  for (const group of metadata.row_groups) {
    const expanded = Number(group.total_byte_size);
    budget.bound('maxInputBytes', expanded);
    budget.hold(expanded * 4);
    budget.work(expanded);
  }
  if (args.selection) {
    const columns = await resolveSelection(await parseSelection(args.selection, budget), names.map(name => new TextEncoder().encode(name)), false, budget);
    names = columns.map(index => names[index]!);
  }
  let rowStart = 0, rowEnd = totalRows;
  if (args.options!.has('row-group-index')) {
    const index = Number(args.options!.get('row-group-index'));
    if (!Number.isSafeInteger(index) || index < 0 || index >= metadata.row_groups.length) throw new XanError('--row-group-index out of bounds');
    rowStart = metadata.row_groups.slice(0, index).reduce((sum, group) => sum + Number(group.num_rows), 0);
    rowEnd = rowStart + Number(metadata.row_groups[index]!.num_rows);
  }
  const bounded: Compressors = {};
  for (const [name, decode] of Object.entries(compressors)) {
    bounded[name as keyof Compressors] = (input, length) => {
      budget.bound('maxInputBytes', length);
      budget.hold(length);
      budget.work(length);
      return decode(input, length);
    };
  }
  const data = await parquetReadObjects({
    file: { byteLength: bytes.length, slice(start, end) { budget.check(); return bytes.slice(start, end).buffer; } },
    metadata, columns: names, rowStart, rowEnd, compressors: bounded,
    parsers: {
      timestampFromMicroseconds: value => parquetTimestamp(value, 3),
      timestampFromNanoseconds: value => parquetTimestamp(value, 6),
    },
    onPage() { budget.check(); },
  });
  return [names, ...data.map(row => names.map(name => cellValue(row[name])))];
}

export function readNpy(bytes: Uint8Array, budget: Budget): string[][] {
  if (bytes.length < 10 || bytes[0] !== 147 || cellText(bytes.subarray(1, 6), budget) !== 'NUMPY') throw new XanError('invalid NPY header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = bytes[6];
  if (version !== 1 && version !== 2 && version !== 3) throw new XanError('unsupported NPY version');
  if (version !== 1 && bytes.length < 12) throw new XanError('truncated NPY header');
  const prefix = version === 1 ? 10 : 12;
  const size = version === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  if (prefix + size > bytes.length) throw new XanError('truncated NPY header');
  const header = cellText(bytes.subarray(prefix, prefix + size), budget);
  const property = (name: string): string => {
    let at = header.indexOf(`'${name}'`);
    if (at < 0) at = header.indexOf(`"${name}"`);
    if (at < 0) throw new XanError(`missing NPY ${name}`);
    at = header.indexOf(':', at);
    if (at < 0) throw new XanError('invalid NPY header');
    return header.slice(at + 1).trimStart();
  };
  const descriptor = property('descr'), quote = descriptor[0];
  if (quote !== "'" && quote !== '"') throw new XanError('NPY requires a simple dtype');
  const dtype = descriptor.slice(1, descriptor.indexOf(quote, 1));
  if (!['<f4', '>f4', '=f4', '<f8', '>f8', '=f8'].includes(dtype)) throw new XanError('NPY supports f32 and f64 matrices');
  const shape = property('shape');
  if (!shape.startsWith('(') || !shape.includes(')')) throw new XanError('invalid NPY shape');
  const dimensions = shape.slice(1, shape.indexOf(')')).split(',').map(value => value.trim()).filter(Boolean).map(Number);
  if (dimensions.length !== 2 || dimensions.some(value => !Number.isSafeInteger(value) || value < 0)) throw new XanError('NPY conversion requires a matrix');
  const [height, width] = dimensions as [number, number], stride = Number(dtype[2]);
  budget.bound('maxRecords', height);
  budget.bound('maxColumns', width);
  budget.hold(height * width * 64);
  if (height * width * stride !== bytes.length - prefix - size) throw new XanError('NPY data does not match shape');
  const order = property('fortran_order');
  if (!order.startsWith('False') && !order.startsWith('True')) throw new XanError('invalid NPY order');
  const rows = [Array.from({ length: width }, (_, i) => `dim_${i}`)];
  for (let row = 0; row < height; row++) {
    const values: string[] = [];
    for (let col = 0; col < width; col++) {
      budget.work();
      const index = order.startsWith('True') ? col * height + row : row * width + col;
      const offset = prefix + size + index * stride;
      values.push(String(stride === 4 ? view.getFloat32(offset, dtype[0] !== '>') : view.getFloat64(offset, dtype[0] !== '>')));
    }
    rows.push(values);
  }
  return rows;
}

export function writeNpy(rows: readonly string[][], width: number, dtype: string, budget: Budget): Uint8Array {
  if (dtype !== 'f32' && dtype !== 'f64') throw new XanError('--dtype must be f32 or f64');
  const stride = dtype === 'f32' ? 4 : 8;
  const dictionary = `{'descr': '<f${stride}', 'fortran_order': False, 'shape': (${rows.length}, ${width}), }`;
  const header = dictionary + ' '.repeat((64 - (10 + dictionary.length + 1) % 64) % 64) + '\n';
  const size = 10 + header.length + rows.length * width * stride;
  budget.add('maxOutputBytes', size); budget.hold(size);
  const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
  bytes.set([147, 78, 85, 77, 80, 89, 1, 0]);
  view.setUint16(8, header.length, true);
  bytes.set(new TextEncoder().encode(header), 10);
  let offset = 10 + header.length;
  for (const row of rows) for (const text of row) {
    budget.work();
    const value = Number(text);
    if (!text.trim() || Number.isNaN(value)) throw new XanError('NPY requires numeric cells');
    if (stride === 4) view.setFloat32(offset, value, true); else view.setFloat64(offset, value, true);
    offset += stride;
  }
  return bytes;
}

export function writeSpreadsheet(rows: readonly string[][], budget: Budget): Uint8Array {
  budget.work(rows.reduce((n, row) => n + row.length, 0));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([...rows]), 'Sheet1');
  const bytes = new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
  budget.add('maxOutputBytes', bytes.length); budget.hold(bytes.length);
  return bytes;
}
