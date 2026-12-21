import { afterEach, expect, it, vi } from "vitest";
import { createCellValidator, MAX_SHEET_SIZE, snapshotWorkbook } from "./model.js";
import { SsconvertError, type Cell, type Workbook } from "./index.js";

const limits = { inputBytes: 10000, outputBytes: 10000, cells: 10, sheets: 2, operations: 20 };
const cell: Cell = { row: 0, column: 0, value: { kind: "string", value: "aé🧪" } };
const workbook = (cells: readonly Cell[]): Workbook => ({
  sheets: [{ id: "s", name: "Data", size: MAX_SHEET_SIZE, cells }]
});

afterEach(() => vi.unstubAllGlobals());

it("does not allocate rich-text boundary storage for ordinary cells", () => {
  const validator = createCellValidator(limits);
  let allocations = 0;
  vi.stubGlobal("Set", class extends Set {
    constructor() { super(); allocations++; }
  });
  validator.validate(cell, MAX_SHEET_SIZE);
  expect(allocations).toBe(0);
  validator.validate({ ...cell, richText: [] }, MAX_SHEET_SIZE);
  expect(allocations).toBe(1);
});

it("keeps every supported coordinate exactly representable and distinct", () => {
  const { rows, columns } = MAX_SHEET_SIZE;
  expect(Number.isSafeInteger(rows * columns)).toBe(true);
  const cells = [[0, 0], [0, columns - 1], [1, 0], [rows - 1, 0], [rows - 1, columns - 1]]
    .map(([row, column]) => ({ ...cell, row: row!, column: column! }));
  expect(snapshotWorkbook(workbook(cells), limits)).toEqual(workbook(cells));
  for (const duplicate of cells) {
    expect(() => snapshotWorkbook(workbook([...cells, { ...duplicate }]), limits))
      .toThrowError(new SsconvertError("invalid-request", "Duplicate cell address"));
  }
  expect(() => snapshotWorkbook(workbook([cell, { ...cell, row: -0, column: -0 }]), limits))
    .toThrowError("Duplicate cell address");
});

it.each([
  { row: -1 }, { column: -1 }, { row: 0.5 }, { column: 0.5 },
  { row: MAX_SHEET_SIZE.rows }, { column: MAX_SHEET_SIZE.columns },
  { row: Number.MAX_SAFE_INTEGER }, { row: "0" }, { column: null }
])("rejects invalid coordinates before duplicate detection: %j", fields => {
  expect(() => snapshotWorkbook(workbook([cell, { ...cell, ...fields } as Cell]), limits))
    .toThrowError(new SsconvertError("invalid-request", "Invalid cell address"));
});

it.each([
  [{ value: null }, "Invalid cell value"],
  [{ value: { kind: "number", value: "1" } }, "Invalid cell value"],
  [{ cachedResult: { kind: "boolean", value: 1 } }, "Invalid cell value"],
  [{ value: { kind: "number", value: 1, format: false } }, "Invalid number value format"],
  [{ formula: 1 }, "Invalid cell text"],
  [{ formulaDirty: 1 }, "Invalid formula dirty state"],
  [{ arrayStringLiterals: 1 }, "Invalid formula array string semantics"],
  [{ style: null }, "Invalid workbook record"],
  [{ richText: null }, "Invalid workbook array"],
  [{ richText: false }, "Invalid workbook array"],
  [{ richText: {} }, "Invalid workbook array"],
  [{ richText: [null] }, "Invalid workbook record"],
  [{ richText: [{ start: 0, end: 1, attributes: null }] }, "Invalid workbook record"],
  [{ richText: [{ start: 0, end: 2, attributes: {} }] }, "Invalid rich text range"],
  [{ richText: [{ start: -1, end: 1, attributes: {} }] }, "Invalid rich text range"],
  [{ richText: [{ start: 3, end: 1, attributes: {} }] }, "Invalid rich text range"],
  [{ richText: [{ start: 0, end: 8, attributes: {} }] }, "Invalid rich text range"],
  [{ value: { kind: "byte-string", value: "61" } }, "Valid UTF-8 must use an ordinary string value"],
  [{ value: { kind: "byte-string", value: "FF" } }, "Invalid canonical byte-string"]
] as const)("preserves cell validation errors: %j", (fields, message) => {
  expect(() => snapshotWorkbook(workbook([{ ...cell, ...fields } as Cell]), limits))
    .toThrowError(new SsconvertError("invalid-request", message));
});

it("validates explicit empty rich text and UTF-8 byte boundaries", () => {
  for (const richText of [[], [{ start: 1, end: 7, attributes: {} }]]) {
    const source = workbook([{ ...cell, richText }]);
    expect(snapshotWorkbook(source, limits)).toEqual(source);
  }
  const validator = createCellValidator(limits);
  expect(() => validator.validate({ ...cell, richText: undefined } as unknown as Cell, MAX_SHEET_SIZE))
    .toThrowError("Invalid workbook array");
  expect(() => validator.validate({ ...cell, value: null, richText: [] } as unknown as Cell, MAX_SHEET_SIZE))
    .toThrowError("Invalid cell value");
  expect(() => validator.validate({ ...cell, value: { kind: "blank" }, richText: [
    { start: 0, end: 0, attributes: {} }
  ] }, MAX_SHEET_SIZE)).toThrowError("Invalid rich text range");
});

it("preserves byte-string work charges and exact budget failures without rich text", () => {
  const source = workbook([{ ...cell, value: { kind: "byte-string", value: "ff8061" } }]);
  const charges: number[] = [];
  expect(snapshotWorkbook(source, { ...limits, workbookWork: 12 }, amount => charges.push(amount)))
    .toEqual(source);
  expect(charges).toEqual(Array(12).fill(1));
  expect(() => snapshotWorkbook(source, { ...limits, workbookWork: 11 }))
    .toThrowError(new SsconvertError("resource-limit", "ssconvert workbook work limit exceeded"));
});
