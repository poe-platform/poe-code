import { SsconvertError } from "../../contracts.js";
import { DEFAULT_SHEET_SIZE, MAX_SHEET_SIZE, formatA1, type CellValue } from "@poe-code/spreadsheet-ast";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import { isUnicodeAlpha } from "../../workbook/unicode-sheet-name.js";
import { comparison, error, numeric, numericResult } from "../values.js";
import { admitMatrix, asBoolean, collect, numberArg, scalarArg, str, textArg, wildcard } from "./common.js";
import type { FunctionHost, FunctionImplementation, SpecialForm, Value } from "./types.js";
import { regexSearch } from "./perl-sed.js";

function dimensions(value: Value): { height: number; width: number } {
  return value.kind === "range" ? { height: value.lastRow - value.firstRow + 1, width: value.lastColumn - value.firstColumn + 1 }
    : value.kind === "matrix" ? { height: value.rows.length, width: value.rows[0]?.length ?? 0 } : { height: 1, width: 1 };
}
function entry(value: Value, row: number, column: number, host: FunctionHost): CellValue {
  host.tick();
  return value.kind === "range" ? host.read(value.sheets[0]!, value.firstRow + row, value.firstColumn + column)
    : value.kind === "matrix" ? value.rows[row]?.[column] ?? error("#N/A") : host.scalar(value);
}
export function* filter(args: Parameters<SpecialForm>[0], host: FunctionHost): Generator<() => Value, Value, Value> {
  if (args.length < 2 || args.length > 3) return error("#VALUE!");
  const source = yield () => host.evaluate(args[0]!, true, true);
  const include = yield () => host.evaluate(args[1]!, true, true);
  if (source.kind === "error") return source;
  if (include.kind === "error") return include;
  if (source.kind === "range" && source.sheets.length !== 1 || include.kind === "range" && include.sheets.length !== 1)
    return error("#VALUE!");
  const dims = dimensions(source), mask = dimensions(include);
  const vertical = mask.width === 1 && mask.height === dims.height;
  if (!vertical && !(mask.height === 1 && mask.width === dims.width)) return error("#VALUE!");
  const length = vertical ? dims.height : dims.width;
  if (length > host.context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
  const selected: number[] = [];
  for (let index = 0; index < length; index++) {
    const value = (yield () => entry(include, vertical ? index : 0, vertical ? 0 : index, host)) as CellValue;
    if (value.kind === "error") return value;
    const keep = asBoolean(value);
    if (keep === undefined) return error("#VALUE!");
    if (keep) selected.push(index);
  }
  if (!selected.length) {
    if (!args[2]) return error("#CALC!");
    if (args[2].kind === "omitted") return numericResult(0);
    const fallback = yield () => host.evaluate(args[2]!, true, true);
    return fallback.kind === "range" ? yield () => host.matrix(fallback) : fallback;
  }
  const height = vertical ? selected.length : dims.height, width = vertical ? dims.width : selected.length;
  if (height * width > host.context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
  const rows: CellValue[][] = [];
  for (let row = 0; row < height; row++) {
    const values: CellValue[] = [];
    for (let column = 0; column < width; column++) {
      const value = (yield () => entry(source, vertical ? selected[row]! : row, vertical ? column : selected[column]!, host)) as CellValue;
      values.push(value.kind === "blank" ? numericResult(0) : value);
    }
    rows.push(values);
  }
  return admitMatrix(rows, host);
}

function find(value: Value, seek: CellValue, vertical: boolean, mode: number, searchMode: number, host: FunctionHost, legacy = false): number {
  if (value.kind === "range" && value.sheets.length !== 1) return -2;
  const { height, width } = dimensions(value), length = vertical ? height : width;
  if (length > host.context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert lookup limit exceeded");
  if (!validSeek(seek) && seek.kind !== "blank") return -1;
  if (!legacy && mode === 3 && (searchMode === 2 || searchMode === -2)) return -2;
  if (!legacy && mode === 3 && seek.kind !== "string") return -1;
  const regex = !legacy && mode === 3 && seek.kind === "string" ? regexSearch(seek.value, host) : undefined;
  if (searchMode === 2 || searchMode === -2 || legacy && mode !== 0) {
    // Range materialization retains its position across suspended dependency reads.
    // Only read the lookup vector; other table cells remain lazy.
    const vector = value.kind === "range" ? host.matrix({ ...value,
      lastRow: vertical ? value.lastRow : value.firstRow,
      lastColumn: vertical ? value.firstColumn : value.lastColumn
    }) : value;
    const data: { value: CellValue; index: number }[] = [];
    for (let index = 0; index < length; index++) {
      const item = entry(vector, vertical ? index : 0, vertical ? 0 : index, host);
      if (item.kind === seek.kind) data.push({ value: item, index });
    }
    let low = 0, high = data.length - 1, last = -1;
    const direction = legacy ? mode < 0 ? -1 : 1 : searchMode === -2 ? -1 : 1;
    while (low <= high) {
      host.tick(); let mid = Math.floor((low + high) / 2), order = comparison(seek, data[mid]!.value);
      if (!order) {
        if (legacy) {
          const step = mode > 0 ? 1 : -1;
          while (mid + step > 0 && mid + step < data.length && comparison(seek, data[mid + step]!.value) === 0) { host.tick(); mid += step; }
        }
        return data[mid]!.index;
      }
      order *= direction;
      if (order > 0) { last = mid; low = mid + 1; } else high = mid - 1;
    }
    if (legacy) return last < 0 ? -1 : data[last]!.index;
    // Descending searches put the smaller neighbour at low rather than high.
    const selected = mode === -direction ? high : mode === direction ? low : -1;
    return selected < 0 || selected >= data.length ? -1 : data[selected]!.index;
  }
  let best: { value: CellValue; index: number } | undefined;
  for (let offset = 0; offset < length; offset++) {
    const index = searchMode === -1 ? length - offset - 1 : offset;
    const item = entry(value, vertical ? index : 0, vertical ? 0 : index, host);
    // Lookup equality preserves types, including genuinely empty keys.
    if (item.kind !== seek.kind) continue;
    host.tick();
    if (regex ? item.kind === "string" && regex(item.value)
      : mode === 2 && seek.kind === "string" ? item.kind === "string" && wildcard(seek.value, item.value, host)
      : comparison(seek, item) === 0) return index;
    if (mode !== -1 && mode !== 1) continue;
    const order = comparison(seek, item);
    if ((mode === -1 ? order > 0 : order < 0) && (!best || (mode === -1 ? comparison(item, best.value) > 0 : comparison(item, best.value) < 0))) best = { value: item, index };
  }
  return best?.index ?? -1;
}
const excelSortErrors = ["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#GETTING_DATA"];
function excelSortComparison(a: CellValue, b: CellValue, order: number): number {
  // Empty cells stay last in both directions, distinct from zero and empty text.
  if (a.kind === "blank") return b.kind === "blank" ? 0 : 1;
  if (b.kind === "blank") return -1;
  if (a.kind === "error" && b.kind === "error") {
    const left = excelSortErrors.indexOf(a.value), right = excelSortErrors.indexOf(b.value);
    if (left >= 0 && right >= 0) return order * (left - right);
  }
  return order * comparison(a, b);
}
function validSeek(value: CellValue) { return value.kind === "number" || value.kind === "string" || value.kind === "boolean"; }
function quoteSheet(name: string): string {
  if (!name) return "";
  const chars = Array.from(name);
  const asciiLetter = (c: string) => c >= "A" && c <= "Z" || c >= "a" && c <= "z";
  const asciiDigit = (c: string) => c >= "0" && c <= "9";
  const simple = chars.every((c, index) => isUnicodeAlpha(c.codePointAt(0)!) || c === "_" || index > 0 && (asciiDigit(c) || c === "."));
  let offset = 0, column = 0;
  while (offset < chars.length && asciiLetter(chars[offset]!)) {
    column = column * 26 + chars[offset]!.toUpperCase().charCodeAt(0) - 64; offset++;
  }
  const digits = chars.slice(offset);
  const row = Number(digits.join(""));
  // std_sheet_name_quote uses maximum supported dimensions, not current sheet size.
  const cellName = offset > 0 && digits.length > 0 && digits.every(asciiDigit) && column <= MAX_SHEET_SIZE.columns && row > 0 && row <= MAX_SHEET_SIZE.rows;
  return simple && !cellName ? name : "'" + name.split("\\").join("\\\\").split("'").join("\\'") + "'";
}
export const lookupFunctions: Readonly<Record<string, FunctionImplementation>> = {
  TRIMRANGE: (args, host) => {
    const source = args[0]!;
    if (source.kind === "range" && source.sheets.length !== 1) return error("#VALUE!");
    const rowMode = Math.trunc(numberArg(args, 1, host, 3)), columnMode = Math.trunc(numberArg(args, 2, host, 3));
    if (![0, 1, 2, 3].includes(rowMode) || ![0, 1, 2, 3].includes(columnMode)) return error("#VALUE!");
    const { height, width } = dimensions(source);
    let top = height, bottom = -1, left = width, right = -1;
    const include = (value: CellValue, row: number, column: number) => {
      host.tick();
      if (value.kind === "blank") return;
      top = Math.min(top, row); bottom = Math.max(bottom, row);
      left = Math.min(left, column); right = Math.max(right, column);
    };
    if (rowMode || columnMode) {
      if (source.kind === "range") {
        let offset = 0;
        for (const value of host.storedRangeValues(source, position => { offset = position; }))
          include(value, Math.floor(offset / width), offset % width);
      } else {
        for (let row = 0; row < height; row++) for (let column = 0; column < width; column++)
          include(entry(source, row, column, host), row, column);
      }
      if (bottom < 0) return error("#CALC!");
    }
    const firstRow = rowMode & 1 ? top : 0, lastRow = rowMode & 2 ? bottom : height - 1;
    const firstColumn = columnMode & 1 ? left : 0, lastColumn = columnMode & 2 ? right : width - 1;
    const rows = lastRow - firstRow + 1, columns = lastColumn - firstColumn + 1;
    if (rows * columns > host.context.limits.cells)
      throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
    return admitMatrix(Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, column) => {
      const value = entry(source, firstRow + row, firstColumn + column, host);
      return value.kind === "blank" ? numericResult(0) : value;
    })), host);
  },
  ...Object.fromEntries(["WRAPCOLS", "WRAPROWS"].map(name => [name, ((args, host) => {
    const vector = args[0]!, { height, width } = dimensions(vector);
    if (height !== 1 && width !== 1 || vector.kind === "range" && vector.sheets.length !== 1) return error("#VALUE!");
    const count = Math.trunc(numberArg(args, 1, host));
    if (count < 1) return error("#NUM!");
    const length = height * width, columns = name === "WRAPCOLS";
    const rows = columns ? count : Math.ceil(length / count), cols = columns ? Math.ceil(length / count) : count;
    if (rows * cols > host.context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
    const pad = args[2] === undefined ? error("#N/A") : host.scalar(args[2]);
    return admitMatrix(Array.from({ length: rows }, (_, row) => Array.from({ length: cols }, (_, column) => {
      host.tick();
      const index = columns ? column * count + row : row * count + column;
      if (index >= length) return pad;
      const value = entry(vector, height === 1 ? 0 : index, height === 1 ? index : 0, host);
      return value.kind === "blank" ? numericResult(0) : value;
    })), host);
  }) satisfies FunctionImplementation])),
  EXPAND: (args, host) => {
    const source = args[0]!;
    if (source.kind === "range" && source.sheets.length !== 1) return error("#VALUE!");
    const size = dimensions(source);
    const height = Math.trunc(numberArg(args, 1, host, size.height)), width = Math.trunc(numberArg(args, 2, host, size.width));
    if (height < size.height || width < size.width || height > 1048576 || width > 16384) return error("#VALUE!");
    if (height * width > host.context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
    const pad = args[3] === undefined ? error("#N/A") : host.scalar(args[3]);
    return admitMatrix(Array.from({ length: height }, (_, row) => Array.from({ length: width }, (_, column) => {
      if (row >= size.height || column >= size.width) { host.tick(); return pad; }
      const value = entry(source, row, column, host);
      return value.kind === "blank" ? numericResult(0) : value;
    })), host);
  },
  SEQUENCE: (args, host) => {
    if (!args.length) return error("#N/A");
    const height = Math.floor(numberArg(args, 0, host, 1)), width = Math.floor(numberArg(args, 1, host, 1));
    const start = numberArg(args, 2, host, 1), step = numberArg(args, 3, host, 1);
    if (height < 0 || width < 0 || height > 1048576 || width > 16384) return error("#VALUE!");
    if (height === 0 || width === 0) return error("#CALC!");
    if (height * width > host.context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
    return admitMatrix(Array.from({ length: height }, (_, row) => Array.from({ length: width }, (_, column) => {
      host.tick();
      return numericResult(start + (row * width + column) * step);
    })), host);
  },
  ...Object.fromEntries(["ADDRESS", "EXCEL.ADDRESS"].map(functionName => [functionName, ((args, host) => {
    const row = Math.trunc(numberArg(args, 0, host)), column = Math.trunc(numberArg(args, 1, host)), mode = Math.trunc(numberArg(args, 2, host, 1));
    // Native Gnumeric accepts modes 5..8; Excel only accepts 1..4.
    if (mode < 1 || mode > (functionName === "EXCEL.ADDRESS" ? 4 : 8)) return error("#VALUE!");
    const relativeRow = [3, 4, 7, 8].includes(mode), relativeColumn = [2, 4, 6, 8].includes(mode), a1 = args[3] === undefined || asBoolean(scalarArg(args, 3, host));
    const name = args[4] === undefined ? undefined : textArg(args, 4, host), current = host.book.sheets.find(sheet => sheet.id === host.position.sheet)!;
    const target = name === undefined ? current : host.book.sheets.find(sheet => foldSheetName(sheet.name) === foldSheetName(name)) ?? current;
    const size = target.size ?? DEFAULT_SHEET_SIZE;
    const absoluteRow = !a1 && relativeRow ? host.position.row + row : row - 1, absoluteColumn = !a1 && relativeColumn ? host.position.column + column : column - 1;
    if (absoluteRow < 0 || absoluteColumn < 0 || absoluteRow >= size.rows || absoluteColumn >= size.columns) return error("#VALUE!");
    const address = a1 ? formatA1(row - 1, column - 1) : "", split = address.split("").findIndex(c => c >= "0" && c <= "9");
    const ref = a1 ? (relativeColumn ? "" : "$") + address.slice(0, split) + (relativeRow ? "" : "$") + address.slice(split)
      : "R" + (relativeRow ? row === 0 ? "" : `[${row}]` : row) + "C" + (relativeColumn ? column === 0 ? "" : `[${column}]` : column);
    return str((name === undefined ? "" : quoteSheet(name) + "!") + ref);
  }) satisfies FunctionImplementation])),
  ...Object.fromEntries(["ROW", "COLUMN"].map(name => [name, ((args, host) => {
    const value = args[0], vertical = name === "ROW";
    let first = (vertical ? host.position.row : host.position.column) + 1, count = 1;
    if (value !== undefined) {
      if (value.kind !== "range") return error("#VALUE!");
      first = (vertical ? value.firstRow : value.firstColumn) + 1;
      count = vertical ? value.lastRow - value.firstRow + 1 : value.lastColumn - value.firstColumn + 1;
    } else if (host.array) {
      const group = host.book.sheets.find(sheet => sheet.id === host.position.sheet)?.formulaGroups?.find(group => group.kind === "array" && group.range.startRow === host.position.row && group.range.startColumn === host.position.column);
      if (group) count = vertical ? group.range.endRow - group.range.startRow + 1 : group.range.endColumn - group.range.startColumn + 1;
    }
    if (count === 1) return numericResult(first);
    if (count > host.context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
    return admitMatrix(vertical ? Array.from({ length: count }, (_, index) => { host.tick(); return [numericResult(first + index)]; }) : [Array.from({ length: count }, (_, index) => { host.tick(); return numericResult(first + index); })], host);
  }) satisfies FunctionImplementation])),
  COLUMNS: args => numericResult(dimensions(args[0]!).width),
  ROWS: args => numericResult(dimensions(args[0]!).height),
  COLUMNNUMBER: (args, host) => {
    const name = textArg(args, 0, host).toUpperCase(); let n = 0;
    for (const c of name.startsWith("$") ? name.slice(1) : name) { host.tick(); if (c < "A" || c > "Z") return error("#VALUE!"); n = n * 26 + c.charCodeAt(0) - 64; }
    const size = host.book.sheets.find(sheet => sheet.id === host.position.sheet)?.size ?? DEFAULT_SHEET_SIZE;
    return n > 0 && n <= size.columns ? numericResult(n) : error("#VALUE!");
  },
  HYPERLINK: args => args[1] ?? args[0]!,
  ...Object.fromEntries(["INDIRECT", "EXCEL.INDIRECT"].map(name => [name, ((args, host) => {
    // An absent style defaults to A1; Excel's explicit empty slot selects R1C1.
    const a1 = args[1] === undefined ? name === "INDIRECT" || args.length < 2 : asBoolean(scalarArg(args, 1, host)) === true;
    return host.indirect(textArg(args, 0, host), a1);
  }) satisfies FunctionImplementation])),
  ...Object.fromEntries(["OFFSET", "EXCEL.OFFSET"].map(functionName => [functionName, ((args, host) => {
    const range = args[0]; if (range?.kind !== "range") return error("#VALUE!");
    const row = Math.trunc(numberArg(args, 1, host)), column = Math.trunc(numberArg(args, 2, host));
    const height = numberArg(args, 3, host, range.lastRow - range.firstRow + 1), width = numberArg(args, 4, host, range.lastColumn - range.firstColumn + 1);
    const firstRow = range.firstRow + row, firstColumn = range.firstColumn + column;
    const size = host.book.sheets.find(sheet => sheet.id === host.position.sheet)?.size ?? DEFAULT_SHEET_SIZE;
    if (firstRow < 0 || firstColumn < 0 || firstRow >= size.rows || firstColumn >= size.columns) return error("#REF!");
    if (height < 0 || width < 0) return error("#VALUE!");
    // Excel rejects an empty reference with #REF!; native Gnumeric uses #VALUE!.
    if (functionName === "EXCEL.OFFSET" && (height === 0 || width === 0)) return error("#REF!");
    if (height < 1 || width < 1) return error("#VALUE!");
    const lastRow = firstRow + Math.trunc(height) - 1, lastColumn = firstColumn + Math.trunc(width) - 1;
    if (lastRow >= size.rows || lastColumn >= size.columns) return error("#REF!");
    return { ...range, firstRow, lastRow, firstColumn, lastColumn };
  }) satisfies FunctionImplementation])),
  SHEETS: (args, host) => numericResult(args[0] === undefined ? host.book.sheets.length : args[0].kind === "range" ? args[0].sheets.length : 1),
  SHEET: (args, host) => {
    const value = args[0];
    if (value !== undefined && value.kind !== "range" && (value.kind !== "string" || value.value === "")) return error("#N/A");
    if (value?.kind === "range" && value.sheets.length !== 1) return error("#NUM!");
    const sheet = value === undefined ? host.book.sheets.find(sheet => sheet.id === host.position.sheet) : value.kind === "range" ? value.sheets[0] : value.kind === "string" ? host.book.sheets.find(sheet => foldSheetName(sheet.name) === foldSheetName(value.value)) : undefined;
    return sheet ? numericResult(host.book.sheets.indexOf(sheet) + 1) : error("#NUM!");
  },
  ...Object.fromEntries(["HLOOKUP", "VLOOKUP"].map(name => [name, ((args, host) => {
    const seek = scalarArg(args, 0, host), table = args[1]!, offset = Math.trunc(numberArg(args, 2, host)), vertical = name === "VLOOKUP", dims = dimensions(table);
    if (seek.kind === "error") return seek;
    if (!validSeek(seek)) return error("#N/A");
    if (offset <= 0) return error("#VALUE!");
    if (offset > (vertical ? dims.width : dims.height)) return error("#REF!");
    if (table.kind === "string") return error("#VALUE!");
    const approx = args[3] === undefined || asBoolean(scalarArg(args, 3, host)), mode = approx ? 1 : seek.kind === "string" && [...seek.value].some(c => "*?~".includes(c)) ? 2 : 0;
    const index = find(table, seek, vertical, mode, 1, host, !!approx);
    if (index === -2) return error("#VALUE!");
    if (asBoolean(scalarArg(args, 4, host))) return numericResult(index);
    return index < 0 ? error("#N/A") : entry(table, vertical ? index : offset - 1, vertical ? offset - 1 : index, host);
  }) satisfies FunctionImplementation])),
  MATCH: (args, host) => {
    const seek = scalarArg(args, 0, host), area = args[1]!, dims = dimensions(area), mode = Math.trunc(numberArg(args, 2, host, 1));
    if (!validSeek(seek) || dims.width > 1 && dims.height > 1) return error("#N/A");
    const wildcardMode = mode === 0 && seek.kind === "string" && [...seek.value].some(c => "*?~".includes(c));
    const index = find(area, seek, dims.width <= 1, wildcardMode ? 2 : mode, 1, host, mode !== 0);
    return index === -2 ? error("#VALUE!") : index < 0 ? error("#N/A") : numericResult(index + 1);
  },
  LOOKUP: (args, host) => {
    const seek = scalarArg(args, 0, host), area = args[1]!, dims = dimensions(area), vertical = dims.width < dims.height;
    if (seek.kind === "error") return seek;
    if (!validSeek(seek)) return error("#N/A");
    const result = args[2] ?? area, resultDims = dimensions(result), resultVertical = args[2] ? resultDims.width < resultDims.height : vertical;
    if (args[2] && resultDims.width > 1 && resultDims.height > 1) return error("#N/A");
    const index = find(area, seek, vertical, 1, 1, host, true);
    if (index < 0) return error("#N/A");
    const row = resultVertical ? index : resultDims.height - 1, column = resultVertical ? resultDims.width - 1 : index;
    if (row >= resultDims.height || column >= resultDims.width) return result.kind === "range" ? numericResult(0) : error("#N/A");
    return entry(result, row, column, host);
  },
  ...Object.fromEntries(["XMATCH", "XLOOKUP"].map(name => [name, ((args, host) => {
    const seek = scalarArg(args, 0, host), area = args[1]!, dims = dimensions(area), vertical = dims.width <= dims.height, lookup = name === "XLOOKUP";
    if (dims.width !== 1 && dims.height !== 1) return error("#VALUE!");
    if (lookup) {
      const resultDims = dimensions(args[2]!);
      if (vertical ? dims.height !== resultDims.height : dims.width !== resultDims.width) return error("#VALUE!");
    }
    const mode = Math.trunc(numberArg(args, lookup ? 4 : 2, host));
    if (![-1, 0, 1, 2, 3].includes(mode)) return error("#VALUE!");
    const searchMode = Math.trunc(numberArg(args, lookup ? 5 : 3, host, 1));
    if (lookup && mode === 2 && (searchMode === 2 || searchMode === -2)) return error("#VALUE!");
    if (seek.kind === "error") return seek;
    if (!validSeek(seek) && !(lookup && seek.kind === "blank")) return lookup ? args[3] ?? error("#N/A") : error("#N/A");
    const index = find(area, seek, vertical, mode, searchMode, host);
    if (index === -2) return error("#VALUE!");
    if (index < 0) return lookup ? args[3] ?? error("#N/A") : error("#N/A");
    if (!lookup) return numericResult(index + 1);
    const result = args[2]!, resultDims = dimensions(result);
    if ((vertical ? resultDims.width : resultDims.height) === 1) {
      const selected = entry(result, vertical ? index : 0, vertical ? 0 : index, host);
      return selected.kind === "blank" ? numericResult(0) : selected;
    }
    return admitMatrix(vertical ? [Array.from({ length: resultDims.width }, (_, column) => entry(result, index, column, host))] : Array.from({ length: resultDims.height }, (_, row) => [entry(result, row, index, host)]), host);
  }) satisfies FunctionImplementation])),
  TRANSPOSE: (args, host) => { const rows = host.matrix(args[0]!).rows; return admitMatrix(Array.from({ length: rows[0]?.length ?? 0 }, (_, column) => rows.map(row => { host.tick(); return row[column]!; })), host); },
  FLIP: (args, host) => {
    const rows = host.matrix(args[0]!).rows, vertical = args[1] === undefined || asBoolean(scalarArg(args, 1, host));
    if (rows.length === 1 && rows[0]?.length === 1) return rows[0][0]!;
    return admitMatrix(vertical ? [...rows].reverse() : rows.map(row => [...row].reverse()), host);
  },
  "EXCEL.SORT": (args, host) => {
    const rows = host.matrix(args[0]!).rows;
    const index = Math.trunc(numberArg(args, 1, host, 1)) - 1, order = numberArg(args, 2, host, 1);
    const byColumn = asBoolean(scalarArg(args, 3, host));
    if (index < 0 || index >= (byColumn ? rows.length : rows[0]?.length ?? 0) || order !== 1 && order !== -1) return error("#VALUE!");
    const groups = byColumn ? Array.from({ length: rows[0]?.length ?? 0 }, (_, column) => rows.map(row => { host.tick(); return row[column]!; })) : [...rows];
    groups.sort((a, b) => { host.tick(); return excelSortComparison(a[index]!, b[index]!, order); });
    return admitMatrix(rows.map((values, row) => values.map((_, column) => {
      host.tick();
      const value = groups[byColumn ? column : row]![byColumn ? row : column]!;
      return value.kind === "blank" ? numericResult(0) : value;
    })), host);
  },
  SORT: (args, host) => {
    const values = collect(args[0]!, host), failure = values.find(value => value.kind === "error"); if (failure) return failure;
    const order = Math.trunc(numberArg(args, 1, host)); if (order !== 0 && order !== 1) return error("#VALUE!");
    const numbers = values.filter(value => value.kind === "number").map(value => value.value);
    numbers.sort((a, b) => { host.tick(); return order ? a - b : b - a; });
    return admitMatrix(numbers.map(number => [numericResult(number)]), host);
  },
  TOCOL: (args, host) => {
    const source = args[0]!, ignore = Math.trunc(numberArg(args, 1, host));
    if (ignore < 0 || ignore > 3 || source.kind === "range" && source.sheets.length !== 1) return error("#VALUE!");
    const byColumn = asBoolean(scalarArg(args, 2, host)), { height, width } = dimensions(source);
    if (height * width > host.context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
    const rows: CellValue[][] = [];
    for (let index = 0; index < height * width; index++) {
      const value = entry(source, byColumn ? index % height : Math.floor(index / width),
        byColumn ? Math.floor(index / height) : index % width, host);
      if ((ignore & 1) && value.kind === "blank" || (ignore & 2) && value.kind === "error") continue;
      rows.push([value.kind === "blank" ? numericResult(0) : value]);
    }
    return rows.length ? admitMatrix(rows, host) : error("#CALC!");
  },
  UNIQUE: (args, host) => {
    const rows = host.matrix(args[0]!).rows, byColumn = asBoolean(scalarArg(args, 1, host)), once = asBoolean(scalarArg(args, 2, host));
    admitMatrix(rows, host);
    // At most one bucket entry per admitted row/column, without retaining text keys.
    // Byte strings keep the original comparison order and conditional rejection.
    const buckets = rows.some(row => row.some(value => { host.tick(); return value.kind === "byte-string"; }))
      ? undefined : new Map<number, number[]>();
    const groups = byColumn ? Array.from({ length: rows[0]?.length ?? 0 }, (_, column) => rows.map(row => { host.tick(); return row[column]!; })) : rows;
    const kept: CellValue[][] = [], counts: number[] = [];
    for (const group of groups) {
      host.tick();
      let hash = 2166136261;
      if (buckets) for (const value of group) {
        host.tick();
        hash = Math.imul(hash ^ value.kind.charCodeAt(0), 16777619);
        // Match comparison's default Unicode folding, independent of locale.
        if (value.kind === "string") for (let index = 0; index < value.value.length; index++) host.tick();
        const text = value.kind === "string" ? foldSheetName(value.value) : value.kind === "blank" ? "" : String(value.value);
        for (let index = 0; index < text.length; index++) {
          host.tick(); hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
        }
        hash = Math.imul(hash, 16777619);
      }
      const candidates = buckets?.get(hash);
      let match = -1;
      // Hashes only select candidates; collisions still use the exact equality rule.
      for (const index of buckets ? candidates ?? [] : counts.keys()) if (group.every((value, column) => { host.tick(); const previous = kept[index]![column]!; return value.kind === previous.kind && comparison(value, previous) === 0; })) { match = index; break; }
      if (match < 0) {
        if (candidates) candidates.push(kept.length); else buckets?.set(hash, [kept.length]);
        kept.push([...group]); counts.push(1);
      } else counts[match] = counts[match]! + 1;
    }
    const result = kept.filter((_, index) => !once || counts[index] === 1);
    if (!result.length) return error("#VALUE!");
    return admitMatrix(byColumn ? Array.from({ length: rows.length }, (_, row) => result.map(column => column[row]!)) : result, host);
  }
};
export const lookupSpecialForms: Readonly<Record<string, SpecialForm>> = {
  ...Object.fromEntries(["HSTACK", "VSTACK"].map(name => [name, ((args, host) => {
    if (!args.length) return error("#VALUE!");
    const vertical = name === "VSTACK";
    const sources: { value: Value; height: number; width: number }[] = [];
    let height = 0, width = 0;
    for (const arg of args) {
      host.tick();
      const value = host.evaluate(arg, true, true);
      if (value.kind === "range" && value.sheets.length !== 1) return error("#VALUE!");
      const dims = dimensions(value);
      height = vertical ? height + dims.height : Math.max(height, dims.height);
      width = vertical ? Math.max(width, dims.width) : width + dims.width;
      if (height * width > host.context.limits.cells)
        throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
      sources.push({ value, ...dims });
    }
    const rows = Array.from({ length: height }, () => Array.from({ length: width }, () => {
      host.tick(); return error("#N/A");
    }));
    let offset = 0;
    for (const source of sources) {
      for (let row = 0; row < source.height; row++) for (let column = 0; column < source.width; column++) {
        const value = entry(source.value, row, column, host);
        rows[vertical ? offset + row : row]![vertical ? column : offset + column] = value.kind === "blank" ? numericResult(0) : value;
      }
      offset += vertical ? source.height : source.width;
    }
    return admitMatrix(rows, host);
  }) satisfies SpecialForm])),
  ...Object.fromEntries(["CHOOSECOLS", "CHOOSEROWS"].map(name => [name, ((args, host) => {
    if (args.length < 2) return error("#VALUE!");
    const source = host.evaluate(args[0]!, true, true);
    if (source.kind === "error") return source;
    if (source.kind === "range" && source.sheets.length !== 1) return error("#VALUE!");
    const vertical = name === "CHOOSEROWS", dims = dimensions(source);
    const length = vertical ? dims.height : dims.width, selected: number[] = [];
    for (const arg of args.slice(1)) {
      const indices = host.evaluate(arg, true, true);
      for (const value of collect(indices, host)) {
        if (value.kind === "error") return value;
        const index = Math.trunc(numeric(value) ?? NaN);
        if (!Number.isFinite(index) || index === 0 || Math.abs(index) > length) return error("#VALUE!");
        if ((selected.length + 1) * (vertical ? dims.width : dims.height) > host.context.limits.cells)
          throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
        selected.push(index < 0 ? length + index : index - 1);
      }
    }
    const height = vertical ? selected.length : dims.height, width = vertical ? dims.width : selected.length;
    return admitMatrix(Array.from({ length: height }, (_, row) => Array.from({ length: width }, (_, column) => {
      const value = entry(source, vertical ? selected[row]! : row, vertical ? column : selected[column]!, host);
      return value.kind === "blank" ? numericResult(0) : value;
    })), host);
  }) satisfies SpecialForm])),
  ...Object.fromEntries(["DROP", "TAKE"].map(name => [name, ((args, host) => {
    if (args.length < 2 || args.length > 3) return error("#VALUE!");
    const source = host.evaluate(args[0]!, true, true);
    if (source.kind === "error") return source;
    if (source.kind === "range" && source.sheets.length !== 1) return error("#VALUE!");
    const { height, width } = dimensions(source), starts = [0, 0], sizes = [height, width];
    for (let axis = 0; axis < 2; axis++) {
      const arg = args[axis + 1];
      if (!arg || arg.kind === "omitted") continue;
      const value = host.scalar(host.evaluate(arg, false));
      if (value.kind === "error") return value;
      const count = numeric(value);
      if (count === undefined) return error("#VALUE!");
      const truncated = Math.trunc(count);
      if (truncated === 0) return error("#CALC!");
      const length = sizes[axis]!, selected = Math.min(Math.abs(truncated), length);
      sizes[axis] = name === "TAKE" ? selected : length - selected;
      starts[axis] = name === "TAKE" ? truncated < 0 ? length - selected : 0 : truncated > 0 ? selected : 0;
    }
    if (!sizes[0] || !sizes[1]) return error("#CALC!");
    if (sizes[0] * sizes[1] > host.context.limits.cells)
      throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
    return admitMatrix(Array.from({ length: sizes[0] }, (_, row) => Array.from({ length: sizes[1]! }, (_, column) => {
      const value = entry(source, row + starts[0]!, column + starts[1]!, host);
      return value.kind === "blank" ? numericResult(0) : value;
    })), host);
  }) satisfies SpecialForm])),
  ANCHORARRAY: (args, host) => {
    if (args.length !== 1) return error("#N/A");
    const anchor = host.evaluate(args[0]!, true);
    if (anchor.kind === "error") return anchor;
    if (anchor.kind !== "range" || anchor.sheets.length !== 1 || anchor.firstRow !== anchor.lastRow || anchor.firstColumn !== anchor.lastColumn)
      return error("#REF!");
    const sheet = anchor.sheets[0]!;
    const value = host.read(sheet, anchor.firstRow, anchor.firstColumn);
    if (value.kind === "error") return value;
    const group = sheet.formulaGroups?.find(group => {
      host.tick();
      return group.kind === "array" && group.range.startRow === anchor.firstRow && group.range.startColumn === anchor.firstColumn;
    });
    if (!group) return error("#REF!");
    return { ...anchor, lastRow: group.range.endRow, lastColumn: group.range.endColumn };
  },
  SORTBY: (args, host) => {
    if (args.length < 2) return error("#VALUE!");
    const source = host.evaluate(args[0]!, true, true);
    if (source.kind === "error") return source;
    const rows = host.matrix(source).rows, height = rows.length, width = rows[0]?.length ?? 0;
    const keys: { values: readonly CellValue[]; order: number }[] = [];
    let byColumn: boolean | undefined;
    for (let index = 1; index < args.length; index += 2) {
      const value = host.evaluate(args[index]!, true, true);
      if (value.kind === "error") return value;
      const key = host.matrix(value).rows;
      const vertical = key.length === height && key[0]?.length === 1;
      const horizontal = key.length === 1 && key[0]?.length === width;
      if (!vertical && !horizontal) return error("#VALUE!");
      byColumn ??= !vertical;
      if (byColumn ? !horizontal : !vertical) return error("#VALUE!");
      const direction = args[index + 1];
      const orderValue = direction && direction.kind !== "omitted" ? host.scalar(host.evaluate(direction)) : numericResult(1);
      if (orderValue.kind === "error") return orderValue;
      const order = numeric(orderValue);
      if (order !== 1 && order !== -1) return error("#VALUE!");
      const values = byColumn ? key[0]! : key.map(row => { host.tick(); return row[0]!; });
      const failure = values.find(cell => { host.tick(); return cell.kind === "error"; });
      if (failure) return failure;
      keys.push({ values, order });
    }
    const indices = Array.from({ length: byColumn ? width : height }, (_, index) => index);
    indices.sort((a, b) => {
      for (const key of keys) {
        host.tick();
        const order = excelSortComparison(key.values[a]!, key.values[b]!, key.order);
        if (order) return order;
      }
      return a - b;
    });
    return admitMatrix(Array.from({ length: height }, (_, row) => Array.from({ length: width }, (_, column) => {
      host.tick();
      const value = rows[byColumn ? row : indices[row]!]![byColumn ? indices[column]! : column]!;
      return value.kind === "blank" ? numericResult(0) : value;
    })), host);
  },
  CHOOSE: (args, host) => {
    if (!args.length) return error("#VALUE!");
    const indices = host.evaluate(args[0]!, false);
    const array = host.array && (indices.kind === "matrix" || indices.kind === "range");
    const choices = new Map<number, Value>();
    const select = (index: CellValue): Value => {
      if (index.kind === "error") return index;
      if (index.kind !== "number" && index.kind !== "boolean") return error("#VALUE!");
      const choice = Math.trunc(Number(index.value));
      if (!(choice >= 1 && choice < args.length)) return error("#VALUE!");
      if (!choices.has(choice)) {
        const selected = args[choice]!;
        const value = selected.kind === "omitted" ? numericResult(0) : host.evaluate(selected);
        choices.set(choice, array ? host.matrix(value) : value);
      }
      return choices.get(choice)!;
    };
    if (!array) return select(host.scalar(indices));
    const selectors = host.matrix(indices).rows;
    let height = selectors.length, width = selectors[0]?.length ?? 0;
    const selected = selectors.map(row => row.map(index => {
      host.tick();
      const value = host.matrix(select(index));
      height = Math.max(height, value.rows.length);
      width = Math.max(width, value.rows[0]?.length ?? 0);
      return value;
    }));
    if (height * width > host.context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
    return admitMatrix(Array.from({ length: height }, (_, row) => Array.from({ length: width }, (_, column) => {
      host.tick();
      const value = selected[selected.length === 1 ? 0 : row]?.[selected[0]?.length === 1 ? 0 : column];
      return value?.rows[value.rows.length === 1 ? 0 : row]?.[value.rows[0]?.length === 1 ? 0 : column] ?? error("#N/A");
    })), host);
  },
  AREAS: (args, host) => {
    if (args.length !== 1) return error("#VALUE!");
    let source = args[0]!; while (source.kind === "parentheses") source = source.child;
    const value = host.evaluate(source, true);
    if (source.kind === "literal" && value.kind === "error") return value;
    let count = 0;
    const pending: Value[] = [value];
    while (pending.length) {
      host.tick();
      const area = pending.pop()!;
      if (area.kind === "set") {
        for (const child of area.values) pending.push(child);
      } else if (area.kind === "range") count++;
      else return error("#VALUE!");
    }
    return numericResult(count);
  },
  ...Object.fromEntries(["INDEX", "EXCEL.INDEX"].map(functionName => [functionName, ((args, host) => {
    if (!args.length || args.length > 4) return error("#VALUE!");
    let source = args[0]!; while (source.kind === "parentheses") source = source.child;
    // Excel names retain reference areas; native named sets remain arrays.
    const areaSet = source.kind === "binary" && source.op === "union" || functionName === "EXCEL.INDEX" && source.kind === "name";
    let value = host.evaluate(source, areaSet); if (value.kind === "error") return value;
    const offsets: number[] = [0, 0, 0];
    for (let index = 1; index < args.length; index++) {
      const cell = host.scalar(host.evaluate(args[index]!, false)); if (cell.kind === "error") return cell;
      const n = numeric(cell); if (n === undefined) return error("#VALUE!"); offsets[index - 1] = Math.trunc(n) - 1;
    }
    if (areaSet && value.kind === "set") {
      const areas: Value[] = [], pending: Value[] = [value];
      while (pending.length) {
        host.tick();
        const area = pending.pop()!;
        if (area.kind === "set") for (let index = area.values.length - 1; index >= 0; index--) pending.push(area.values[index]!);
        else areas.push(area);
      }
      if (offsets[2]! < 0 || offsets[2]! >= areas.length) return error("#REF!");
      value = areas[offsets[2]!]!;
      if (value.kind === "error") return value;
    } else if (value.kind === "range" && value.sheets.length > 1) {
      // Retain the original span until evaluation so relative sheet endpoints
      // keep their meaning when an imported Lotus formula is copied.
      if (offsets[2]! < 0 || offsets[2]! >= value.sheets.length) return error("#REF!");
      value = { ...value, sheets: [value.sheets[offsets[2]!]!] };
    } else if (offsets[2] !== 0) return error("#REF!");
    const dims = dimensions(value);
    // With no column argument, a single-row source uses the index as a column.
    const horizontal = args.length === 2 && dims.height === 1;
    const row = horizontal ? 0 : offsets[0]!, column = horizontal ? offsets[0]! : offsets[1]!;
    if (row < -1 || column < -1) return error(value.kind === "matrix" ? "#VALUE!" : "#REF!");
    if (row >= dims.height || column >= dims.width) return error("#REF!");
    // A zero argument (offset -1) selects the entire dimension.
    const firstRow = Math.max(0, row), lastRow = row === -1 ? dims.height - 1 : row;
    const firstColumn = Math.max(0, column), lastColumn = column === -1 ? dims.width - 1 : column;
    if (value.kind === "range") return { ...value, firstRow: value.firstRow + firstRow, lastRow: value.firstRow + lastRow, firstColumn: value.firstColumn + firstColumn, lastColumn: value.firstColumn + lastColumn };
    if (value.kind !== "matrix") return error("#REF!");
    if (row === -1 || column === -1) return admitMatrix(value.rows.slice(firstRow, lastRow + 1).map(cells => cells.slice(firstColumn, lastColumn + 1)), host);
    // Native value_area_fetch_x_y converts an empty array element to zero.
    const selected = entry(value, row, column, host);
    return selected.kind === "blank" ? numericResult(0) : selected;
  }) satisfies SpecialForm])),
  ARRAY: (args, host) => {
    const values: CellValue[] = [];
    for (const arg of args) collect(host.evaluate(arg, true, false, true), host, values);
    return !values.length ? error("#VALUE!") : values.length === 1 ? values[0]! : admitMatrix(values.map(value => [value]), host);
  }
};
