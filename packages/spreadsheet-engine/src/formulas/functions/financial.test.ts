import { expect, it } from "vitest";
import { recalculateWorkbook } from "../evaluator.js";

it.each([
  [2400, 0, 0.15, 4294967296, 0],
  [-2400, -5000, 0.15, 4294967296, 0],
  [2400, 0, 0, 4294967296, 0],
  [2400, 0, 0.15, 0, 900],
  [2400, 0, 0.15, 1, 562],
  [2400, 0, 0.15, 2, 352],
  [2400, 2000, 0, 1, 0],
  [2400, 3000, 0, 1, 1200],
  [2400, 3000, 0, 2, 0],
])("AMORDEGRC(%s, dates, %s, rate %s, period %s) settles without redundant periods", (cost, salvage, rate, period, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Data", cells: [{ row: 0, column: 0,
    formula: `=AMORDEGRC(${cost},43831,44196,${salvage},${period},${rate},0)`, value: { kind: "blank" },
  }] }] }, {
    signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 10, sheets: 1, operations: 1000, workbookWork: 10000 },
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expected });
});

it.each([2, -1, -0.5, 0.5, 1.5])("rejects cumulative payment timing code %s", timing => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Loan", cells:
    ["CUMIPMT", "CUMPRINC"].map((name, row) => ({ row, column: 0,
      formula: `=${name}(0.1,2,100,1,2,${timing})`, value: { kind: "blank" as const },
    }))
  }] }, {
    signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 10, sheets: 1, operations: 1000, workbookWork: 10000 },
  }, true);
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "error", value: "#NUM!" }, { kind: "error", value: "#NUM!" },
  ]);
});

it.each([0.3, 0.1, 0.01, 1.1])("finds the unique two-payment XIRR for recovery %s without a guess", recovery => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Recovery", cells: [{ row: 0, column: 0,
    formula: `=XIRR({-100000;${100000 * recovery}},{45000;45090})`, value: { kind: "blank" },
  }] }] }, {
    signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 10, sheets: 1, operations: 1000, workbookWork: 10000 },
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({
    kind: "number", value: expect.closeTo(Math.pow(recovery, 365 / 90) - 1, 12),
  });
});

it.each(["100000;30000", "-100000;-30000", "0;30000", "-100000;0", "0;0"])("rejects XIRR payments without both signs: %s", values => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Recovery", cells: [{ row: 0, column: 0,
    formula: `=XIRR({${values}},{45000;45090})`, value: { kind: "blank" },
  }] }] }, {
    signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 10, sheets: 1, operations: 1000, workbookWork: 10000 },
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#NUM!" });
});
