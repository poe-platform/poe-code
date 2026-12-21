import { SsconvertError } from "./errors.js";
import type { WorkbookLimits } from "./limits.js";
import type {
  Cell,
  AxisMetadata,
  CellUpdate,
  NamedExpression,
  Range,
  Sheet,
  SheetSize,
  UnsupportedRecord,
  Workbook
} from "./index.js";
import { foldSheetName } from "./case-fold.js";
import { decodeByteString, byteStringValue } from "./byte-value.js";

export const DEFAULT_SHEET_SIZE: SheetSize = Object.freeze({ rows: 65536, columns: 256 });
export const MAX_SHEET_SIZE: SheetSize = Object.freeze({ rows: 16777216, columns: 16384 });
function invalid(message: string): never {
  throw new SsconvertError("invalid-request", message);
}
function ownField(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    invalid("Invalid workbook record");
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor && !Object.hasOwn(descriptor, "value")) invalid("Unsupported workbook accessor");
  return descriptor?.value;
}
function boundedArray(value: unknown, maximum: number): readonly unknown[] {
  if (!Array.isArray(value)) invalid("Invalid workbook array");
  if (value.length > maximum)
    throw new SsconvertError("resource-limit", "ssconvert workbook storage limit exceeded");
  return value;
}
function requiredString(value: unknown, message: string, empty = true) {
  if (typeof value !== "string" || (!empty && !value)) invalid(message);
}
function optionalType(value: unknown, type: string, message: string) {
  if (value !== undefined && typeof value !== type) invalid(message);
}
function checkRecord(
  value: unknown,
  arrays: readonly string[] = [],
  records: readonly string[] = []
): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    invalid("Invalid workbook record");
  for (const key of arrays)
    if (Object.hasOwn(value, key) && !Array.isArray((value as Record<string, unknown>)[key]))
      invalid("Invalid workbook array");
  for (const key of records)
    if (Object.hasOwn(value, key)) checkRecord((value as Record<string, unknown>)[key]);
}
function checkImportedRecords(records: readonly UnsupportedRecord[] | undefined) {
  for (const record of records ?? []) {
    checkRecord(record);
    requiredString(record.source, "Invalid imported record source");
    requiredString(record.kind, "Invalid imported record kind");
    if (!["retained", "dropped"].includes(record.disposition))
      invalid("Invalid imported record disposition");
  }
}
function index(value: number, maximum: number) {
  if (!Number.isSafeInteger(value) || value < 0 || value >= maximum)
    invalid("Invalid cell address");
}
export function validSheetSize(size: SheetSize): boolean {
  return [
    [size.rows, MAX_SHEET_SIZE.rows],
    [size.columns, MAX_SHEET_SIZE.columns]
  ].every(
    ([value, maximum]) =>
      Number.isSafeInteger(value) &&
      value! >= 128 &&
      value! <= maximum! &&
      (value! & (value! - 1)) === 0
  );
}
export function parseA1(
  address: string,
  size: SheetSize = MAX_SHEET_SIZE
): { row: number; column: number } {
  let offset = address.startsWith("$") ? 1 : 0,
    column = 0,
    letters = 0;
  while (offset < address.length) {
    const code = address.charCodeAt(offset);
    const digit = code >= 97 && code <= 122 ? code - 96 : code >= 65 && code <= 90 ? code - 64 : 0;
    if (!digit) break;
    column = column * 26 + digit;
    if (column > size.columns) invalid("Invalid A1 address");
    letters++;
    offset++;
  }
  if (address[offset] === "$") offset++;
  if (!letters || offset === address.length || address[offset] === "0")
    invalid("Invalid A1 address");
  let row = 0;
  for (; offset < address.length; offset++) {
    const code = address.charCodeAt(offset) - 48;
    if (code < 0 || code > 9) invalid("Invalid A1 address");
    row = row * 10 + code;
    if (row > size.rows) invalid("Invalid A1 address");
  }
  index(row - 1, size.rows);
  index(column - 1, size.columns);
  return { row: row - 1, column: column - 1 };
}
export function formatA1(row: number, column: number, size: SheetSize = MAX_SHEET_SIZE): string {
  index(row, size.rows);
  index(column, size.columns);
  let letters = "";
  for (let value = column + 1; value > 0; value = Math.floor((value - 1) / 26))
    letters = String.fromCharCode(65 + ((value - 1) % 26)) + letters;
  return letters + String(row + 1);
}
export function getCell(sheet: Sheet, row: number, column: number): Cell | undefined {
  index(row, (sheet.size ?? DEFAULT_SHEET_SIZE).rows);
  index(column, (sheet.size ?? DEFAULT_SHEET_SIZE).columns);
  return sheet.cells.find((cell) => cell.row === row && cell.column === column);
}
export function resolveName(
  book: Workbook,
  name: string,
  sheet?: string
): NamedExpression | undefined {
  return (
    book.names?.find((entry) => entry.name === name && entry.sheet === sheet) ??
    book.names?.find((entry) => entry.name === name && entry.sheet === undefined)
  );
}
function checkRange(range: Range, size: SheetSize) {
  checkRecord(range);
  index(range.startRow, size.rows);
  index(range.endRow, size.rows);
  index(range.startColumn, size.columns);
  index(range.endColumn, size.columns);
  if (range.endRow < range.startRow || range.endColumn < range.startColumn)
    invalid("Reversed cell range");
}
function ownershipBudgets(limits: WorkbookLimits) {
  const admitted: Record<string, number | undefined> = Object.create(null);
  for (const key of [
    "inputBytes",
    "outputBytes",
    "cells",
    "sheets",
    "operations",
    "workbookNodes",
    "workbookTextBytes",
    "workbookWork",
    "workbookDepth"
  ]) {
    const value = ownField(limits, key);
    if (
      value === undefined &&
      (key === "workbookNodes" || key === "workbookTextBytes" || key === "workbookWork" || key === "workbookDepth")
    )
      continue;
    if (typeof value !== "number" || (value !== Infinity && !Number.isSafeInteger(value)) || value < 0)
      invalid("Invalid workbook limits");
    admitted[key] = value;
  }
  const nodeLimit =
    admitted.workbookNodes ??
    admitted.inputBytes! + admitted.cells! * 32 + admitted.operations! * 32 + admitted.sheets! * 32;
  const textLimit =
    admitted.workbookTextBytes ??
    admitted.inputBytes! + admitted.cells! * 256 + admitted.operations! * 256 + admitted.sheets! * 256;
  if ((nodeLimit !== Infinity && !Number.isSafeInteger(nodeLimit)) || (textLimit !== Infinity && !Number.isSafeInteger(textLimit)))
    invalid("Invalid workbook limits");
  return {
    nodeLimit,
    textLimit,
    workLimit: admitted.workbookWork ?? nodeLimit,
    depthLimit: admitted.workbookDepth ?? Infinity,
    cells: admitted.cells!,
    sheets: admitted.sheets!,
    operations: admitted.operations!
  };
}
/** Successive copies share node/text budgets without retaining prior records.
 * Depth is relative to the containing document when copying streamed children.
 * Only JSON-like owned data is admitted; no prototypes, accessors or capabilities. */
export interface RecordSnapshot {
  <T>(records: T, depth?: number): T;
  /** Copy the current admission counters without retaining previously copied data. */
  fork(): RecordSnapshot;
}

type OwnedRecord = { value: object; nodes: number; textBytes: number; depth: number };
// Only records created and deeply frozen here can be reused across admissions.
const ownedRecords = new WeakMap<object, OwnedRecord>();

export function createRecordSnapshot(limits: WorkbookLimits): RecordSnapshot {
  const budgets = ownershipBudgets(limits);
  // Shared graphs must not round away charges when their logical size grows.
  const nodeLimit = Math.min(budgets.nodeLimit, Number.MAX_SAFE_INTEGER);
  const textLimit = Math.min(budgets.textLimit, Number.MAX_SAFE_INTEGER), depthLimit = budgets.depthLimit;
  function create(nodes: number, textBytes: number): RecordSnapshot {
    const ancestors = new Set<object>();
    let deepest = 0, omissions = 0;
    function copy(value: unknown, depth: number, copies: WeakMap<object, OwnedRecord>): unknown {
      deepest = Math.max(deepest, depth);
      const cached = value !== null && typeof value === "object" ? ownedRecords.get(value) ?? copies.get(value) : undefined;
      if (cached) {
        deepest = Math.max(deepest, depth + cached.depth);
        if (depth + cached.depth > depthLimit)
          throw new SsconvertError("resource-limit", "ssconvert workbook depth limit exceeded");
        nodes += cached.nodes;
        if (nodes > nodeLimit)
          throw new SsconvertError("resource-limit", "ssconvert workbook nodes limit exceeded");
        textBytes += cached.textBytes;
        if (textBytes > textLimit)
          throw new SsconvertError("resource-limit", "ssconvert workbook text limit exceeded");
        return cached.value;
      }
      const startNodes = nodes, startText = textBytes, startOmissions = omissions;
      if (depth > depthLimit)
        throw new SsconvertError("resource-limit", "ssconvert workbook depth limit exceeded");
      if (++nodes > nodeLimit)
        throw new SsconvertError("resource-limit", "ssconvert workbook nodes limit exceeded");
      if (typeof value === "string") {
        for (const character of value) {
          const point = character.codePointAt(0)!;
          textBytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
          if (textBytes > textLimit)
            throw new SsconvertError("resource-limit", "ssconvert workbook text limit exceeded");
        }
        return value;
      }
      if (value === null || typeof value === "boolean") return value;
      if (typeof value === "number") {
        if (!Number.isFinite(value)) invalid("Nonfinite workbook number");
        return value;
      }
      if (typeof value !== "object" || value === undefined) invalid("Unsupported workbook data");
      if (ancestors.has(value)) invalid("Cyclic workbook data");
      if (
        !Array.isArray(value) &&
        Object.getPrototypeOf(value) !== Object.prototype &&
        Object.getPrototypeOf(value) !== null
      )
        invalid("Unsupported workbook prototype");
      if (Object.getOwnPropertySymbols(value).length) invalid("Unsupported workbook symbol");
      ancestors.add(value);
      const parentDepth = deepest;
      deepest = depth;
      const result: Record<string, unknown> | unknown[] = Array.isArray(value)
        ? []
        : (Object.create(null) as Record<string, unknown>);
      if (Array.isArray(value) && value.length > nodeLimit - nodes)
        throw new SsconvertError("resource-limit", "ssconvert workbook nodes limit exceeded");
      const keys = Object.getOwnPropertyNames(value);
      if (keys.length - (Array.isArray(value) ? 1 : 0) > nodeLimit - nodes)
        throw new SsconvertError("resource-limit", "ssconvert workbook nodes limit exceeded");
      let arrayOffset = 0;
      for (const key of keys) {
        if (Array.isArray(value) && key === "length") continue;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor) continue;
        if (Array.isArray(value) && key !== String(arrayOffset++)) invalid("Invalid workbook array");
        if (!Object.hasOwn(descriptor, "value")) invalid("Unsupported workbook accessor");
        if (Array.isArray(value) && descriptor.value === undefined) invalid("Invalid workbook array");
        copy(key, depth + 1, copies);
        if (descriptor.value !== undefined)
          Object.defineProperty(result, key, {
            value: copy(descriptor.value, depth + 1, copies),
            enumerable: true
          });
        else omissions++;
      }
      if (Array.isArray(value) && arrayOffset !== value.length) invalid("Invalid workbook array");
      ancestors.delete(value);
      Object.freeze(result);
      const record = { value: result, nodes: nodes - startNodes, textBytes: textBytes - startText, depth: deepest - depth };
      deepest = Math.max(parentDepth, deepest);
      // Omitted undefined fields have a different admission cost in the output.
      if (omissions === startOmissions) {
        copies.set(value, record);
        ownedRecords.set(result, record);
      }
      return result;
    }
    return Object.freeze(Object.assign(
      <T>(records: T, depth = 0): T => {
        // Mutable inputs may change between streamed records or forked admissions.
        try { return copy(records, depth, new WeakMap()) as T; }
        finally { ancestors.clear(); deepest = 0; omissions = 0; }
      },
      { fork(): RecordSnapshot {
        if (ancestors.size) invalid("Cannot fork an active workbook snapshot");
        return create(nodes, textBytes);
      } }
    ));
  }
  return create(0, 0);
}

export function snapshotRecords<T>(records: T, limits: WorkbookLimits): T {
  return createRecordSnapshot(limits)(records);
}
/** Validate already-owned cells without copying unrelated sheet metadata.
 * Charge metadata work into the same budget before admitting streamed cells. */
export function createCellValidator(limits: WorkbookLimits, onWork?: (amount: number) => void) {
  const { textLimit, workLimit } = ownershipBudgets(limits);
  let work = 0;
  const charge = (amount = 1) => {
    if (!Number.isSafeInteger(amount) || amount < 0) invalid("Invalid workbook work charge");
    if (amount > workLimit - work) throw new SsconvertError("resource-limit", "ssconvert workbook work limit exceeded");
    work += amount; onWork?.(amount);
  };
  return {
    charge,
    validate(cell: Cell, size: SheetSize, admitAddress?: () => void) {
      checkRecord(cell, ["richText"], ["style"]);
      index(cell.row, size.rows);
      index(cell.column, size.columns);
      admitAddress?.();
      for (const value of [cell.formula, cell.format, cell.displayedText, cell.formulaGroup])
        optionalType(value, "string", "Invalid cell text");
      optionalType(cell.formulaDirty, "boolean", "Invalid formula dirty state");
      optionalType(cell.arrayStringLiterals, "boolean", "Invalid formula array string semantics");
      for (const value of [
        cell.value,
        ...(cell.cachedResult === undefined ? [] : [cell.cachedResult])
      ]) {
        if (value === null || typeof value !== "object") invalid("Invalid cell value");
        if (!["blank", "string", "byte-string", "number", "boolean", "error"].includes(value.kind))
          invalid("Invalid cell value");
        if (
          value.kind !== "blank" &&
          typeof value.value !==
            { string: "string", "byte-string": "string", number: "number", boolean: "boolean", error: "string" }[value.kind]
        )
          invalid("Invalid cell value");
        if (value.kind === "byte-string" && byteStringValue(decodeByteString(value.value, charge), charge, textLimit).kind !== "byte-string")
          invalid("Valid UTF-8 must use an ordinary string value");
        if (value.kind === "number") optionalType(value.format, "string", "Invalid number value format");
      }
      if (cell.richText === undefined) return;
      const boundaries = new Set<number>();
      for (const run of cell.richText) {
        checkRecord(run);
        checkRecord(run.attributes);
        if (
          cell.value.kind !== "string" ||
          !Number.isSafeInteger(run.start) ||
          !Number.isSafeInteger(run.end) ||
          run.start < 0 ||
          run.end < run.start
        )
          invalid("Invalid rich text range");
        boundaries.add(run.start);
        boundaries.add(run.end);
      }
      if (cell.value.kind === "string" && boundaries.size) {
        let offset = 0;
        boundaries.delete(0);
        for (const character of cell.value.value) {
          const point = character.codePointAt(0)!;
          offset += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
          boundaries.delete(offset);
          if (!boundaries.size) break;
        }
        if (boundaries.size) invalid("Invalid rich text range");
      }
    }
  };
}

/** Validate an already-owned axis record. */
export function validateAxis(record: AxisMetadata, maximum: number, admitIndex?: () => void): void {
  checkRecord(record, [], ["style"]);
  index(record.index, maximum);
  const repetitions = record.repetitions === undefined ? 1 : record.repetitions;
  if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > maximum - record.index)
    invalid("Invalid axis repetitions");
  admitIndex?.();
  optionalType(record.sizePoints, "number", "Invalid axis size");
  if (record.sizePoints !== undefined && record.sizePoints < 0) invalid("Invalid axis size");
  for (const value of [record.hidden, record.collapsed])
    optionalType(value, "boolean", "Invalid axis metadata");
  if (
    record.outlineLevel !== undefined &&
    (!Number.isSafeInteger(record.outlineLevel) || record.outlineLevel < 0)
  )
    invalid("Invalid axis outline");
}

// Weak keys retain validation only while the owned workbook is still in use.
const validatedWorkbooks = new WeakMap<Workbook, number>();

export function snapshotWorkbook(book: Workbook, limits: WorkbookLimits, onWork?: (amount: number) => void): Workbook {
  const budgets = ownershipBudgets(limits);
  // Count populated storage before copying, never enumerate the sheet grid.
  let sheetCount = 0,
    cellCount = 0;
  for (const field of ["sheets", "detachedSheets"]) {
    const value = ownField(book, field);
    if (field === "detachedSheets" && value === undefined) continue;
    const sheets = boundedArray(value, budgets.sheets - sheetCount);
    sheetCount += sheets.length;
    for (let offset = 0; offset < sheets.length; offset++) {
      const descriptor = Object.getOwnPropertyDescriptor(sheets, String(offset));
      if (!descriptor) invalid("Invalid workbook array");
      if (!Object.hasOwn(descriptor, "value")) invalid("Unsupported workbook accessor");
      const cells = boundedArray(ownField(descriptor.value, "cells"), budgets.cells - cellCount);
      cellCount += cells.length;
    }
  }
  const owned = snapshotRecords(book, limits);
  const previousWork = validatedWorkbooks.get(owned);
  // Ownership still charges this call's node/text/depth budgets. With a work
  // callback, retain the original charge sequence (and cancellation points).
  if (previousWork !== undefined && (!onWork || previousWork === 0)) {
    if (previousWork > budgets.workLimit)
      throw new SsconvertError("resource-limit", "ssconvert workbook work limit exceeded");
    return owned;
  }
  let work = 0;
  const validation = createCellValidator(limits, amount => { work += amount; onWork?.(amount); }), tick = validation.charge;
  checkRecord(
    owned,
    ["names", "dependencies", "unsupportedRecords"],
    ["iteration", "view", "properties"]
  );
  checkImportedRecords(owned.unsupportedRecords);
  optionalType(owned.fullPrecision, "boolean", "Invalid full precision setting");
  optionalType(owned.automaticLabelLookup, "boolean", "Invalid automatic label lookup setting");
  const ids = new Map<string, Sheet>();
  const names = new Set<string>();
  const sheetNames = new Set<string>();
  for (const sheet of owned.sheets) {
    requiredString(sheet.name, "Invalid sheet name", false);
    const folded = foldSheetName(sheet.name);
    if (sheetNames.has(folded)) invalid("Conflicting sheet name");
    sheetNames.add(folded);
  }
  for (const sheet of [...owned.sheets, ...(owned.detachedSheets ?? [])]) {
    checkRecord(
      sheet,
      ["rows", "columns", "merges", "formulaGroups", "labelRanges", "unsupportedRecords"],
      ["size", "view"]
    );
    checkImportedRecords(sheet.unsupportedRecords);
    requiredString(sheet.id, "Invalid sheet ID", false);
    if (ids.has(sheet.id)) invalid("Duplicate or empty sheet ID");
    ids.set(sheet.id, sheet);
    const size = sheet.size ?? DEFAULT_SHEET_SIZE;
    if (!validSheetSize(size)) invalid("Invalid sheet size");
    requiredString(sheet.name, "Empty sheet name", false);
    if (
      sheet.visibility !== undefined &&
      !["visible", "hidden", "very-hidden"].includes(sheet.visibility)
    )
      invalid("Invalid sheet visibility");
    const addresses = new Set<number>();
    for (const cell of sheet.cells) validation.validate(cell, size, () => {
      const key = cell.row * MAX_SHEET_SIZE.columns + cell.column;
      if (addresses.has(key)) invalid("Duplicate cell address");
      addresses.add(key);
    });
    for (const [records, maximum] of [
      [sheet.rows ?? [], size.rows],
      [sheet.columns ?? [], size.columns]
    ] as const) {
      for (const record of records) validateAxis(record, maximum);
      let end = 0;
      for (const record of [...records].sort((a, b) => a.index - b.index)) {
        tick();
        if (record.index < end) invalid("Duplicate axis metadata");
        end = record.index + (record.repetitions ?? 1);
      }
    }
    const merges = sheet.merges ?? [];
    for (let i = 0; i < merges.length; i++) {
      const range = merges[i]!;
      checkRange(range, size);
      for (let previous = 0; previous < i; previous++) {
        tick();
        const other = merges[previous]!;
        if (
          range.startRow <= other.endRow &&
          other.startRow <= range.endRow &&
          range.startColumn <= other.endColumn &&
          other.startColumn <= range.endColumn
        )
          invalid("Overlapping merges");
      }
    }
    const groups = new Map<string, Range>();
    for (const group of sheet.formulaGroups ?? []) {
      checkRecord(group);
      requiredString(group.id, "Invalid formula group", false);
      requiredString(group.expression, "Invalid formula group expression");
      optionalType(group.arrayStringLiterals, "boolean", "Invalid formula array string semantics");
      optionalType(group.dynamic, "boolean", "Invalid dynamic array");
      if (group.dynamic && group.kind !== "array") invalid("Invalid dynamic array");
      if (!["shared", "array"].includes(group.kind)) invalid("Invalid formula group kind");
      if (!group.id || groups.has(group.id)) invalid("Duplicate formula group");
      checkRange(group.range, size);
      groups.set(group.id, group.range);
    }
    for (const cell of sheet.cells)
      if (cell.formulaGroup !== undefined) {
        const range = groups.get(cell.formulaGroup);
        if (
          !range ||
          cell.row < range.startRow ||
          cell.row > range.endRow ||
          cell.column < range.startColumn ||
          cell.column > range.endColumn
        )
          invalid("Invalid formula group member");
      }
  }
  // Resolve stable identities after all visible and detached sheets are validated.
  for (const sheet of ids.values()) for (const pair of sheet.labelRanges ?? []) {
    tick(); checkRecord(pair);
    if (pair.axis !== "row" && pair.axis !== "column") invalid("Invalid label range axis");
    optionalType(pair.dataSheet, "string", "Invalid label data sheet");
    const target = pair.dataSheet === undefined ? sheet : ids.get(pair.dataSheet);
    if (!target) invalid("Invalid label data sheet");
    checkRange(pair.labels, sheet.size ?? DEFAULT_SHEET_SIZE);
    checkRange(pair.data, target.size ?? DEFAULT_SHEET_SIZE);
  }
  for (const name of owned.names ?? []) {
    checkRecord(name, [], ["position"]);
    requiredString(name.name, "Invalid named expression", false);
    requiredString(name.expression, "Invalid named expression");
    optionalType(name.arrayStringLiterals, "boolean", "Invalid formula array string semantics");
    if (!name.name || (name.sheet !== undefined && !ids.has(name.sheet)))
      invalid("Invalid named expression scope");
    const key = JSON.stringify([name.sheet ?? null, name.name]);
    if (names.has(key)) invalid("Conflicting named expression");
    names.add(key);
    if (name.position !== undefined) {
      const sheet = ids.get(name.position.sheet);
      if (!sheet) invalid("Invalid named expression position");
      // Named-expression parse bases survive deletion of their former row/column.
      index(name.position.row, MAX_SHEET_SIZE.rows);
      index(name.position.column, MAX_SHEET_SIZE.columns);
    }
  }
  if (
    owned.activeSheet !== undefined &&
    !owned.sheets.some((sheet) => sheet.id === owned.activeSheet)
  )
    invalid("Invalid active sheet");
  if (owned.dateSystem !== undefined && !["1900", "1904"].includes(owned.dateSystem))
    invalid("Invalid date system");
  if (
    owned.calculationMode !== undefined &&
    !["automatic", "manual"].includes(owned.calculationMode)
  )
    invalid("Invalid calculation mode");
  if (
    owned.iteration &&
    (typeof owned.iteration.enabled !== "boolean" ||
      typeof owned.iteration.tolerance !== "number" ||
      !Number.isSafeInteger(owned.iteration.maximum) ||
      owned.iteration.maximum < 0 ||
      owned.iteration.tolerance < 0)
  )
    invalid("Invalid iteration settings");
  for (const dependency of owned.dependencies ?? []) {
    checkRecord(dependency, [], ["dependent", "precedent"]);
    if (dependency.dynamic !== undefined && typeof dependency.dynamic !== "boolean") invalid("Invalid dynamic dependency");
    for (const range of [dependency.dependent, dependency.precedent]) {
      checkRecord(range);
      const sheet = ids.get(range.sheet);
      if (!sheet) invalid("Invalid dependency sheet");
      checkRange(range, sheet.size ?? DEFAULT_SHEET_SIZE);
    }
  }
  // Gnumeric value_new_float canonicalizes stored zero. Rebuild only affected
  // frozen records; generic metadata and the caller's records stay untouched.
  function normalizeSheets(sheets: readonly Sheet[]): readonly Sheet[] {
    let changed = false;
    const normalized = sheets.map(sheet => {
      let changedCells = false;
      const cells = sheet.cells.map(cell => {
        const value = cell.value.kind === "number" && Object.is(cell.value.value, -0);
        const cached = cell.cachedResult?.kind === "number" && Object.is(cell.cachedResult.value, -0);
        if (!value && !cached) return cell;
        changedCells = true;
        return Object.freeze({ ...cell,
          ...(value ? { value: Object.freeze({ kind: "number" as const, value: 0 }) } : {}),
          ...(cached ? { cachedResult: Object.freeze({ kind: "number" as const, value: 0 }) } : {})
        });
      });
      if (!changedCells) return sheet;
      changed = true;
      return Object.freeze({ ...sheet, cells: Object.freeze(cells) });
    });
    return changed ? Object.freeze(normalized) : sheets;
  }
  const sheets = normalizeSheets(owned.sheets);
  const detachedSheets = owned.detachedSheets && normalizeSheets(owned.detachedSheets);
  if (sheets === owned.sheets && detachedSheets === owned.detachedSheets) {
    validatedWorkbooks.set(owned, work);
    return owned;
  }
  return Object.freeze({ ...owned, sheets, ...(detachedSheets ? { detachedSheets } : {}) });
}
export function updateWorkbook(
  book: Workbook,
  updates: readonly CellUpdate[],
  limits: WorkbookLimits
): Workbook {
  const budgets = ownershipBudgets(limits);
  if (!Array.isArray(updates)) invalid("Invalid workbook array");
  if (updates.length > budgets.operations)
    throw new SsconvertError("resource-limit", "ssconvert operations limit exceeded");
  book = snapshotWorkbook(book, limits);
  updates = snapshotRecords(updates, limits);
  if (updates.length === 0) return book;
  const sheets = book.sheets.map((sheet) => ({ ...sheet, cells: [...sheet.cells] }));
  const indexed = new Map(
    sheets.map((sheet) => [
      sheet.id,
      {
        sheet,
        addresses: new Map(
          sheet.cells.map((cell, offset) => [`${cell.row}:${cell.column}`, offset])
        )
      }
    ])
  );
  let total =
    sheets.reduce((count, sheet) => count + sheet.cells.length, 0) +
    (book.detachedSheets ?? []).reduce((count, sheet) => count + sheet.cells.length, 0);
  for (const update of updates) {
    checkRecord(update);
    const { sheet: id, ...cell } = update;
    const entry = indexed.get(id);
    if (!entry) invalid(`Unknown sheet: ${id}`);
    const key = `${cell.row}:${cell.column}`,
      offset = entry.addresses.get(key);
    if (offset === undefined) {
      if (++total > budgets.cells)
        throw new SsconvertError("resource-limit", "ssconvert cells limit exceeded");
      entry.addresses.set(key, entry.sheet.cells.length);
      entry.sheet.cells.push(cell);
    } else entry.sheet.cells[offset] = cell;
  }
  return snapshotWorkbook({ ...book, sheets }, limits);
}
