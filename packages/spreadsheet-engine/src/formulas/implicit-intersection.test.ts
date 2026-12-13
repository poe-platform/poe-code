import { describe, expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";

describe("implicit-intersection", () => {
  it.each([
    ["SINGLE(A1:A3)", 1, 3, 2],
    ["POWER(SINGLE(A1:A3),3)", 1, 3, 8],
    ["SINGLE(A1:C1)", 3, 1, 4],
    ["SINGLE(A1)", 3, 3, 1],
    ["SINGLE(42)", 1, 3, 42],
    ["SINGLE({7,8;9,10})", 1, 3, 7],
    ["SINGLE(A1:A3)", 3, 3, "#VALUE!"],
    ["SINGLE(A1:C1)", 3, 3, "#VALUE!"],
    ["SINGLE(A1:B2)", 1, 3, "#VALUE!"],
    ["SINGLE(1/0)", 1, 3, "#DIV/0!"],
    ["SINGLE()", 1, 3, "#N/A"],
    ["SINGLE(1,2)", 1, 3, "#N/A"],
  ] as const)("intersects %s at row %s column %s", (formula, row, column, value) => {
    const result = recalculateWorkbook({ sheets: [{ id: "sheet", name: "Sheet",
      formulaGroups: [{ id: "array", kind: "array", expression: `=${formula}`,
        range: { startRow: row, endRow: row, startColumn: column, endColumn: column } }],
      cells: [
        { row: 0, column: 0, value: { kind: "number", value: 1 } },
        { row: 1, column: 0, value: { kind: "number", value: 2 } },
        { row: 2, column: 0, value: { kind: "number", value: 3 } },
        { row: 0, column: 1, value: { kind: "number", value: 4 } },
        { row: 0, column: 2, value: { kind: "number", value: 5 } },
        { row, column, formula: `=${formula}`, formulaGroup: "array", value: { kind: "blank" } },
      ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 },
    }, true);
    expect(result.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!.value)
      .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
  });
});

describe("indirect-row", () => {
  it.each(['ROW(INDIRECT(E9&":"&E10))', 'ROW(INDIRECT("8:10"))', 'ROW($A8:$A10)'])("retains the reference in array %s", formula => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Tests",
      formulaGroups: [{ id: "a", kind: "array", expression: formula,
        range: { startRow: 8, endRow: 10, startColumn: 1, endColumn: 1 } }],
      cells: [
        { row: 8, column: 4, value: { kind: "number", value: 8 } },
        { row: 9, column: 4, value: { kind: "number", value: 10 } },
        { row: 8, column: 1, formula, formulaGroup: "a", value: { kind: "blank" } }
      ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(result.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value))
      .toEqual([8, 9, 10].map(value => ({ kind: "number", value })));
  });
});

describe("lookup-key-errors", () => {
  describe.each(["VLOOKUP", "HLOOKUP"])("%s lookup keys", name => {
    describe.each([",FALSE", ",TRUE", ""])("range lookup %s", mode => {
      it.each([
        ["=1/0", { kind: "error", value: "#DIV/0!" }],
        ['=VALUE("invalid")', { kind: "error", value: "#VALUE!" }],
        ['="SKU999"', mode === ",FALSE" ? { kind: "error", value: "#N/A" } : { kind: "number", value: 20 }],
        ['="SKU002"', { kind: "number", value: 20 }],
        ['="#DIV/0!"', { kind: "error", value: "#N/A" }]
      ])("propagates errors and distinguishes text keys from errors: %s", (formula, expected) => {
        const vertical = name === "VLOOKUP";
        const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Lookup", cells: [
          { row: 0, column: 0, value: { kind: "string", value: "SKU001" } },
          { row: vertical ? 1 : 0, column: vertical ? 0 : 1, value: { kind: "string", value: "SKU002" } },
          { row: vertical ? 0 : 1, column: vertical ? 1 : 0, value: { kind: "number", value: 10 } },
          { row: 1, column: 1, value: { kind: "number", value: 20 } },
          { row: 0, column: 4, value: { kind: "blank" }, formula },
          { row: 0, column: 5, value: { kind: "blank" }, formula: `=${name}(E1,A1:B2,2${mode})` },
          { row: 0, column: 6, value: { kind: "blank" }, formula: '=IFNA(F1,"Missing")' }
        ] }] }, {
          own() {}, signal: new AbortController().signal,
          environment: { env: {}, locale: "C", timezone: "UTC" },
          limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
        }, true);
        expect(book.sheets[0]!.cells.find(cell => cell.column === 5)?.value).toEqual(expected);
        expect(book.sheets[0]!.cells.find(cell => cell.column === 6)?.value).toEqual(
          expected.value === "#N/A" ? { kind: "string", value: "Missing" } : expected
        );
      });
    });
  });
});

describe("reference-line-breaks", () => {
  it.each([false, true])("scopes Calc line-feed compatibility to referenced literal cells (%s)", ignoreReferenceLineBreaks => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "Hello\nWorld" } },
      { row: 0, column: 1, formula: "=A1", value: { kind: "blank" } },
      { row: 0, column: 2, formula: '=CONCATENATE(A1:A1)', value: { kind: "blank" } },
      { row: 0, column: 3, formula: '=CHAR(10)', value: { kind: "blank" } },
      { row: 0, column: 4, formula: '=D1', value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, { force: true, ignoreReferenceLineBreaks });
    expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
      { kind: "string", value: "Hello\nWorld" },
      { kind: "string", value: ignoreReferenceLineBreaks ? "HelloWorld" : "Hello\nWorld" },
      { kind: "string", value: ignoreReferenceLineBreaks ? "HelloWorld" : "Hello\nWorld" },
      { kind: "string", value: "\n" },
      { kind: "string", value: "\n" }
    ]);
  });
});

describe("repeated-axis", () => {
  it.each(["SUBTOTAL(109,A1:A4)", "AGGREGATE(9,5,A1:A4)"])("%s skips every row in a hidden metadata span", expression => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Data", rows: [{ index: 1, repetitions: 2, hidden: true }],
      cells: [...[10, 20, 30, 40].map((value, row) => ({ row, column: 0, value: { kind: "number" as const, value } })),
        { row: 0, column: 1, value: { kind: "blank" }, formula: "=" + expression }] }] }, {
      own() {}, signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells.find(cell => cell.column === 1)?.value).toEqual({ kind: "number", value: 50 });
  });
});

describe("xlookup-shape", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  // Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // xlsx/tests/calc_tests/LOOKUP_AND_REFERENCE/XLOOKUP.xlsx, Errors!H3:I3.
  it.each([
    '=XLOOKUP("B",{"A";"B"},TRUE)',
    '=XLOOKUP("A",{"A";"B"},{10})',
    '=XLOOKUP("B",{"A";"B"},{10})',
    '=XLOOKUP("A",{"A";"B"},{10;20;30})',
    '=XLOOKUP("A",{"A";"B"},{10,20})',
    '=XLOOKUP("A",{"A","B"},{10})',
    '=XLOOKUP("B",{"A","B"},TRUE)',
    '=XLOOKUP("A",{"A","B"},{10,20,30})',
    '=XLOOKUP("A",{"A","B"},{10;20})',
    '=XLOOKUP("A",{"A","B";"C","D"},{10;20})',
    '=XLOOKUP("Missing",{"A";"B"},{10},"fallback")',
    '=XLOOKUP("Missing",{"A","B"},{10},"fallback")'
  ])("rejects incompatible dimensions in %s", formula => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#VALUE!" });
  });

  it.each([
    ['=XLOOKUP("B",{"A";"B"},{10;20})', 0, 0, [{ kind: "number", value: 20 }]],
    ['=XLOOKUP("A",{"A";"B"},{10,"first";20,"second"})', 0, 1,
      [{ kind: "number", value: 10 }, { kind: "string", value: "first" }]],
    ['=XLOOKUP("B",{"A","B"},{10,20;TRUE,FALSE})', 1, 0,
      [{ kind: "number", value: 20 }, { kind: "boolean", value: false }]],
    ['=XLOOKUP("A",{"A"},{TRUE})', 0, 0, [{ kind: "boolean", value: true }]],
    ['=XLOOKUP("Missing",{"A";"B"},{10;20},"fallback")', 0, 0,
      [{ kind: "string", value: "fallback" }]]
  ] as const)("preserves every selected result cell in %s", (expression, endRow, endColumn, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [], formulaGroups: [
      { id: "lookup", kind: "array", expression, range: { startRow: 0, startColumn: 0, endRow, endColumn } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.map(cell => cell.value)).toEqual(expected);
  });
});
