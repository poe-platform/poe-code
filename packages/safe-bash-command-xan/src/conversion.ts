import { parse as parseToml } from 'smol-toml';
import { marked, type Tokens } from 'marked';
import { widthOf } from 'safe-bash-command-column/display';
import type { ByteSource } from 'safe-bash-contracts/io';
import type { Arguments } from './argv.js';
import { Budget, XanError } from './budget.js';
import { cellText, decimalNumber, emitted, textRow } from './cells.js';
import { readNpy, readParquet, readSpreadsheet, writeNpy, writeSpreadsheet } from './binary-formats.js';
import { decompress, inputFormat } from './input-formats.js';
import type { InputScope } from './io.js';
import { cellValue, getPath, jsonColumns, parseJson, rootPath, sampleSize } from './json-conversion.js';
import type { RecordRow } from './csv.js';
import { parseSelection, resolveSelection } from './selector.js';
import type { Writer } from './writer.js';

async function collect(source: ByteSource, budget: Budget): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of source) {
    budget.hold(chunk.length + 32);
    size += chunk.length;
    budget.bound('maxInputBytes', size);
    chunks.push(chunk.slice());
  }
  // Admit UTF-8 decoding, parser objects, and retained row values before parsing.
  budget.hold(size * 64);
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset); offset += chunk.length;
    budget.work(chunk.length); budget.release(chunk.length + 32);
    const cp = budget.checkpoint(); if (cp) await cp;
  }
  return bytes;
}

async function* convertedRow(values: readonly string[], writer: Writer, budget: Budget): ByteSource {
  budget.bound('maxColumns', values.length);
  let size = 0;
  for (const value of values) {
    const bytes = await budget.textSize(value);
    budget.bound('maxCellBytes', bytes); size += bytes; budget.bound('maxRecordBytes', size);
  }
  yield* textRow(values, writer, budget);
}

async function* tarRows(bytes: Uint8Array, writer: Writer, budget: Budget): ByteSource {
  yield* convertedRow(['path', 'size', 'content'], writer, budget);
  const field = (start: number, length: number): string => {
    const value = bytes.subarray(start, start + length), end = value.indexOf(0);
    return cellText(end < 0 ? value : value.subarray(0, end), budget);
  };
  let longName: string | undefined;
  let attributes: Record<string, string> = {};
  for (let offset = 0; offset < bytes.length;) {
    budget.work(512);
    if (bytes.length - offset < 512) throw new XanError('truncated tar header');
    if (bytes.subarray(offset, offset + 512).every(byte => byte === 0)) return;
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += i >= 148 && i < 156 ? 32 : bytes[offset + i]!;
    if (checksum !== Number.parseInt(field(offset + 148, 8).trim(), 8)) throw new XanError('invalid tar checksum');
    const size = Number.parseInt(field(offset + 124, 12).trim(), 8);
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > bytes.length) throw new XanError('invalid tar entry size');
    const type = field(offset + 156, 1), prefix = field(offset + 345, 155);
    const path = attributes.path ?? longName ?? (prefix ? prefix + '/' : '') + field(offset, 100);
    let content = bytes.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = cellText(content, budget).split('\0')[0]; continue; }
    if (type === 'x' || type === 'g') {
      for (let at = 0; at < content.length;) {
        const space = content.indexOf(32, at);
        const length = Number(cellText(content.subarray(at, space), budget));
        if (space < at || !Number.isSafeInteger(length) || length <= space - at + 1 || at + length > content.length) throw new XanError('invalid tar extended header');
        const entry = cellText(content.subarray(space + 1, at + length - 1), budget), equals = entry.indexOf('=');
        if (equals > 0) attributes[entry.slice(0, equals)] = entry.slice(equals + 1);
        at += length;
      }
      continue;
    }
    longName = undefined; attributes = {};
    if (!size || !['', '0', '7'].includes(type)) continue;
    budget.add('maxRecords', 1);
    if (path.endsWith('.gz')) content = await collect(decompress((async function* () { yield content; })(), path, budget), budget);
    yield* convertedRow([path, String(size), cellText(content, budget)], writer, budget);
  }
}

export async function* fromFormat(args: Arguments, scope: InputScope, budget: Budget, writer: Writer): ByteSource {
  const path = args.inputs[0]!, format = args.options!.get('format') ?? inputFormat(path);
  const bytes = await collect(scope.open(path, args).raw(false), budget);
  if (format === 'tar' || format === 'tar.gz') { yield* tarRows(bytes, writer, budget); return; }
  let table: string[][] | undefined;
  let data: unknown;
  try {
    if (['xls', 'xlsb', 'xlsx', 'ods'].includes(format)) table = await readSpreadsheet(bytes, args, budget);
    else if (format === 'parquet') table = await readParquet(bytes, args, budget);
    else if (format === 'npy') table = readNpy(bytes, budget);
    else {
      const text = cellText(bytes, budget);
      if (['raw', 'txt', 'text', 'lines'].includes(format)) {
        const lines = format === 'raw' ? [text] : text.split('\n');
        if (format !== 'raw' && lines.at(-1) === '') lines.pop();
        yield* convertedRow([args.options!.get('column') ?? args.options!.get('column-name') ?? (format === 'raw' ? 'value' : 'line')], writer, budget);
        for (const line of lines) {
          budget.add('maxRecords', 1);
          yield* convertedRow([format !== 'raw' && line.endsWith('\r') ? line.slice(0, -1) : line], writer, budget);
        }
        return;
      }
      if (format === 'md' || format === 'markdown') {
        const tables: Tokens.Table[] = [];
        marked.walkTokens(marked.lexer(text), token => { if (token.type === 'table') tables.push(token as Tokens.Table); });
        let index = Number(args.options!.get('nth-table') ?? 0);
        if (index < 0) index += tables.length;
        if (!Number.isSafeInteger(index) || !tables[index]) throw new XanError('Markdown table index out of bounds');
        const chosen = tables[index]!;
        table = [chosen.header.map(cell => cell.text), ...chosen.rows.map(row => row.map(cell => cell.text))];
      } else if (format === 'toml') data = parseToml(text);
      else if (format === 'json') data = parseJson(text, budget);
      else if (format === 'jsonl' || format === 'ndjson') data = text.split('\n').filter(line => line.trim()).map(line => parseJson(line, budget));
      else throw new XanError(`unsupported input format: ${format}`);
    }
  } catch (error) {
    budget.check();
    if (error instanceof XanError) throw error;
    throw new XanError(`invalid ${format} input: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (table) {
    for (const row of table) {
      budget.add('maxRecords', 1);
      if (args.options!.has('list-sheets')) yield* emitted(await writer.text(row[0]! + '\n'), budget);
      else yield* convertedRow(row, writer, budget);
    }
    return;
  }
  const root = args.options!.get('root');
  if (root !== undefined) {
    const path = rootPath(root, budget);
    const extract = (value: unknown): unknown => {
      const result = getPath(value, path);
      if (result === undefined) throw new XanError('could not extract at --root');
      return result;
    };
    data = format === 'ndjson' || format === 'jsonl' ? (data as unknown[]).map(extract) : extract(data);
  }
  let rows: unknown[];
  if (Array.isArray(data)) rows = data;
  else if (data !== null && typeof data === 'object') rows = args.options!.has('single-object') ? [data] : Object.entries(data).map(([key, value]) => ({ [args.options!.get('key-column') ?? 'key']: key, [args.options!.get('value-column') ?? 'value']: value }));
  else throw new XanError('JSON input must contain an array or object');
  const columns = jsonColumns(rows, args, budget);
  if (columns.length) yield* convertedRow(columns.map(column => column.name), writer, budget);
  for (const row of rows) {
    budget.add('maxRecords', 1);
    yield* convertedRow(columns.map(column => cellValue(getPath(row, column.path))), writer, budget);
  }
}

export async function* toFormat(args: Arguments, header: RecordRow | undefined, retained: readonly RecordRow[], budget: Budget, writer: Writer): ByteSource {
  const format = args.operand!, options = args.options!;
  const names = header?.cells.map((cell, index) => args.noHeaders ? String(index) : cellText(cell.decoded.view(), budget)) ?? [];
  budget.hold(retained.reduce((n, row) => n + row.cells.reduce((size, cell) => size + cell.decoded.length * 4 + 64, 32), 0));
  let rows = retained.map(row => row.cells.map(cell => cellText(cell.decoded.view(), budget)));
  const select = async (selection: string): Promise<number[]> => resolveSelection(await parseSelection(selection, budget), header?.cells.map(cell => cell.decoded.view()) ?? [], args.noHeaders, budget);
  if (format === 'txt' || format === 'npy') {
    const selected = await select(args.selection || '*');
    if (format === 'txt' && selected.length !== 1) throw new XanError('TXT conversion requires exactly one column');
    rows = rows.map(row => selected.map(column => row[column]!));
    if (format === 'npy') { yield* emitted(writeNpy(rows, selected.length, options.get('dtype') ?? 'f64', budget), budget); return; }
    for (const row of rows) yield* emitted(await writer.text(row[0]! + '\n'), budget);
    return;
  }
  if (format === 'xlsx') {
    yield* emitted(writeSpreadsheet(args.noHeaders ? rows : [names, ...rows], budget), budget); return;
  }
  if (['json', 'jsonl', 'ndjson'].includes(format)) {
    const strings = new Set(options.has('strings') ? await select(options.get('strings')!) : []);
    const sample = rows.slice(0, sampleSize(args, 512));
    const types = names.map((_, column) => {
      if (strings.has(column)) return 'string';
      let type = 'empty';
      for (const row of sample) {
        const text = row[column]!; if (!text) continue;
        const number = decimalNumber(text, budget);
        if (number === undefined || Number.isInteger(number) && !Number.isSafeInteger(number)) return 'string';
        if (type !== 'float') type = text.includes('.') || text.includes('e') || text.includes('E') ? 'float' : 'integer';
      }
      return type;
    });
    if (format === 'json') yield* emitted(await writer.text('['), budget);
    for (let i = 0; i < rows.length; i++) {
      const entries = rows[i]!.flatMap((value, column) => {
        if (!value && options.has('omit')) return [];
        const number = decimalNumber(value, budget), type = types[column];
        return [[names[column]!, !value ? options.has('nulls') ? null : '' : number !== undefined && (type === 'float' || type === 'integer' && Number.isSafeInteger(number) && !value.includes('.') && !value.includes('e') && !value.includes('E')) ? number : value]];
      });
      const object = Object.fromEntries(entries);
      yield* emitted(await writer.text(format === 'json'
        ? (i ? ',\n  ' : '\n  ') + JSON.stringify(object, null, 2).replaceAll('\n', '\n  ')
        : JSON.stringify(object) + '\n'), budget);
    }
    if (format === 'json') yield* emitted(await writer.text(rows.length ? '\n]\n' : ']\n'), budget);
    return;
  }
  if (format === 'html') {
    const escape = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
    yield* emitted(await writer.text('<table>\n'), budget);
    if (!args.noHeaders) yield* emitted(await writer.text('  <thead>\n    <tr>\n' + names.map(name => `      <th>${escape(name)}</th>\n`).join('') + '    </tr>\n  </thead>\n'), budget);
    yield* emitted(await writer.text('  <tbody>\n'), budget);
    for (const row of rows) yield* emitted(await writer.text('    <tr>\n' + row.map(value => `      <td>${escape(value)}</td>\n`).join('') + '    </tr>\n'), budget);
    yield* emitted(await writer.text('  </tbody>\n</table>\n'), budget); return;
  }
  if (format === 'md' || format === 'markdown' || format === 'latex') {
    yield* tableFormat(args, names, rows, budget, writer); return;
  }
  throw new XanError(`unsupported output format: ${format}`);
}

async function* tableFormat(args: Arguments, names: string[], rows: string[][], budget: Budget, writer: Writer): ByteSource {
  const latex = args.operand === 'latex';
  const escapes: Record<string, string> = { '\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}', '<': '\\textless{}', '>': '\\textgreater{}' };
  const escape = (text: string): string => latex ? [...text].map(ch => escapes[ch] ?? ('&%$#_{}'.includes(ch) ? '\\' + ch : ch)).join('') : text.replaceAll('|', '\\|').replaceAll('<', '\\<').replaceAll('>', '\\>');
  const limit = args.options!.has('limit') ? Number(args.options!.get('limit')) : rows.length;
  const sliced = rows.slice(0, limit);
  const numeric = names.map((_, i) => sliced.some(row => row[i]!.trim()) && sliced.every(row => !row[i]!.trim() || decimalNumber(row[i]!.trim(), budget) !== undefined));
  const values = sliced.map(row => row.map(escape));
  if (!latex && sliced.length < rows.length) values.push(names.map(() => '...'));
  const headers = names.map(escape);
  const width = (text: string): number => [...text].reduce((sum, ch) => sum + widthOf(ch.codePointAt(0)!), 0);
  const widths = headers.map((name, i) => values.reduce((maximum, row) => Math.max(maximum, width(row[i]!)), Math.max(latex ? 0 : 3, width(name))));
  const pad = (value: string, column: number): string => value + ' '.repeat(Math.max(0, widths[column]! - width(value)));
  if (latex) {
    yield* emitted(await writer.text(`\\begin{table}[h]\n\\centering\n\\caption{${args.options!.get('caption') ?? ''}}\n\\begin{tabular}{|${numeric.map(value => value ? 'r' : 'c').join('|')}|}\n\\hline\n`), budget);
    if (!args.noHeaders) yield* emitted(await writer.text(headers.map(name => `\\textbf{${name}}`).join(' & ') + ' \\\\\n\\hline\n'), budget);
    for (const row of values) yield* emitted(await writer.text(row.map(pad).join(' & ') + ' \\\\\n'), budget);
    yield* emitted(await writer.text('\\hline\n\\end{tabular}\n\\end{table}\n'), budget);
  } else {
    yield* emitted(await writer.text('| ' + headers.map((name, i) => pad(args.noHeaders ? '' : name, i)).join(' | ') + ' |\n'), budget);
    yield* emitted(await writer.text('| ' + widths.map((width, i) => '-'.repeat(width - (numeric[i] ? 1 : 0)) + (numeric[i] ? ':' : '')).join(' | ') + ' |\n'), budget);
    for (const row of values) yield* emitted(await writer.text('| ' + row.map(pad).join(' | ') + ' |\n'), budget);
  }
}
