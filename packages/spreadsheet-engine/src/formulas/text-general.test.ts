import { describe, expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";

describe("text-general", () => {
  const context: CapabilityContext = { signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 } };

  it.each(["C", "de_DE"])("scopes General TEXT compatibility to numeric formula results (%s)", locale => {
    const book = { sheets: [{ id: "s", name: "Sheet1", cells: [
      '=TEXT(0.000000001,"General")', '=TEXT(-0.000000001,"gEnErAl")',
      '=TEXT(0.000000001,"0.000000000")', '=TEXT("hello","General")', '=0.000000001&""'
    ].map((formula, row) => ({ row, column: 0, formula, value: { kind: "blank" as const } })) }] };
    const baseline = recalculateWorkbook(book, context, true).sheets[0]!.cells.map(cell => cell.value);
    expect(baseline).toEqual(["1E-09", "-1E-09", "0.000000001", "hello", "1E-09"].map(value => ({kind: "string", value})));
    const values: number[] = [];
    const actual = recalculateWorkbook(book, { ...context, environment: { ...context.environment, locale },
      textGeneralNumber(value) { values.push(value); return value < 0 ? "-0.000000001" : "0.000000001"; }
    }, true).sheets[0]!.cells;
    expect(values).toEqual([1e-9, -1e-9]);
    expect(actual.slice(0, 2).map(cell => cell.value)).toEqual(["0.000000001", "-0.000000001"].map(value =>
      ({ kind: "string", value: locale === "C" ? value : value.replace(".", ",") })));
    expect(actual[3]!.value).toEqual(baseline[3]);
    expect(actual[4]!.value).toEqual(baseline[4]);
  });
});

describe("concatenate-intersection", () => {
  it.each([
    ['CONCATENATE(D1:D3,"!")', 0, 1, "string", "Hello!"],
    ['CONCATENATE(D1:D3,"!")', 1, 1, "string", " !"],
    ['CONCATENATE(D1:D3,"!")', 2, 1, "string", "World!"],
    ['CONCATENATE(D1:D3,"!")', 3, 1, "error", "#VALUE!"],
    ['CONCATENATE(D1:F1,"!")', 4, 4, "string", " !"],
    ['CONCATENATE(D1:F1,"!")', 4, 1, "error", "#VALUE!"],
    ['CONCATENATE(D1:E2,"!")', 1, 1, "error", "#VALUE!"],
    ['CONCATENATE(D1:D1,"!")', 4, 1, "string", "Hello!"],
    ['CONCATENATE(Words,"!")', 2, 1, "string", "World!"],
    ['CONCATENATE(Other!D1:D3,"!")', 1, 1, "string", "elsewhere!"],
    ['CONCATENATE(D1:D4,"!")', 1, 1, "string", " !"],
    ['CONCATENATE(D1:D4,"!")', 3, 1, "error", "#DIV/0!"],
    ['CONCATENATE(D1,D2,D3,"!")', 4, 1, "string", "Hello World!"],
    ['CONCAT(D1:D3,"!")', 4, 1, "string", "Hello World!"],
    ['TEXTJOIN("",TRUE,D1:D3,"!")', 4, 1, "string", "Hello World!"],
  ] as const)("evaluates %s at row %s column %s", (formula, row, column, kind, value) => {
    const book = recalculateWorkbook({
      names: [{ name: "Words", expression: "=Sheet!$D$1:$D$3" }],
      sheets: [{ id: "sheet", name: "Sheet", cells: [
        { row: 0, column: 3, value: { kind: "string", value: "Hello" } },
        { row: 1, column: 3, value: { kind: "string", value: " " } },
        { row: 2, column: 3, value: { kind: "string", value: "World" } },
        { row: 3, column: 3, value: { kind: "error", value: "#DIV/0!" } },
        { row: 0, column: 4, value: { kind: "string", value: " " } },
        { row: 0, column: 5, value: { kind: "string", value: "World" } },
        { row, column, formula: `=${formula}`, value: { kind: "blank" } },
      ] }, { id: "other", name: "Other", cells: [
        { row: 0, column: 3, value: { kind: "string", value: "first" } },
        { row: 1, column: 3, value: { kind: "string", value: "elsewhere" } },
        { row: 2, column: 3, value: { kind: "string", value: "last" } },
      ] }],
    }, {
      own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" },
    }, true);
    expect(book.sheets[0]!.cells.find(cell => cell.formula)!.value).toEqual({ kind, value });
  });

  it("preserves range concatenation in an explicit array formula", () => {
    const formula = '=CONCATENATE(D1:D3,"!")';
    const book = recalculateWorkbook({ sheets: [{ id: "sheet", name: "Sheet",
      formulaGroups: [{ id: "array", kind: "array", expression: formula,
        range: { startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 } }],
      cells: [
        ...["Hello", " ", "World"].map((value, row) => ({ row, column: 3, value: { kind: "string" as const, value } })),
        { row: 1, column: 1, formula, formulaGroup: "array", value: { kind: "blank" } },
      ],
    }] }, {
      own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" },
    }, true);
    expect(book.sheets[0]!.cells.find(cell => cell.formula)!.value).toEqual({ kind: "string", value: "Hello World!" });
  });
});

describe("encodeurl", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  // IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // xlsx/tests/calc_tests/TEXT/ENCODEURL.xlsx, ENCODEURL!B50 caches #VALUE!.
  it.each([
    ['ENCODEURL(REPT(" ",10923))', "error", "#VALUE!"],
    ['LEN(ENCODEURL(REPT(" ",10923)))', "error", "#VALUE!"],
    ['IFERROR(ENCODEURL(REPT(" ",10923)),"too long")', "string", "too long"],
    ['LEN(ENCODEURL(REPT(" ",10922)))', "number", 32766],
    ['LEN(ENCODEURL(REPT("é",5461)))', "number", 32766],
    ['ENCODEURL(REPT("é",5462))', "error", "#VALUE!"],
    ['ENCODEURL("a b")', "string", "a%20b"],
    ['ENCODEURL("a b/é😀")', "string", "a%20b%2F%C3%A9%F0%9F%98%80"],
    ['ENCODEURL("AZaz09-._~")', "string", "AZaz09-._~"],
    ['ENCODEURL("")', "string", ""],
    ['ENCODEURL(1/0)', "error", "#DIV/0!"]
  ] as const)("calculates %s within the encoded-result character limit", (formula, kind, value) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
  });
});

describe("exact-numeric", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  // Excel reference: IronCalc cbb40012, calc_tests/TEXT/EXACT.xlsx, Sheet1!C12.
  it.each([
    ['EXACT(1/3,0.333333333333333)', true],
    ['EXACT(0.333333333333333,1/3)', true],
    ['EXACT(1/3,0.333333333333334)', false],
    ['EXACT(1/3,"0.333333333333333")', true],
    ['EXACT(1/3,"0.3333333333333333")', false],
    ['EXACT(-1/3,"-0.333333333333333")', true],
    ['EXACT(2/3,"0.666666666666667")', true],
    ['EXACT(1.7976931348623157E308,"1.79769313486232E+308")', true],
    ['EXACT(1E100,"1E+100")', true],
    ['EXACT(0,"0")', true],
    ['EXACT(1,"1")', true],
    ['EXACT(1,"1.0")', false],
    ['EXACT(TRUE,"TRUE")', true],
    ['EXACT(TRUE,1)', false],
    ['EXACT("Ab","ab")', false],
    ['EXACT("e ","e")', false],
    ['EXACT("0.3333333333333333","0.333333333333333")', false],
    ['EXACT("","")', true]
  ] as const)("compares numeric text at Excel precision: %s", (formula, value) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: "=" + formula, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "boolean", value });
  });

  it("keeps full numeric precision and unrelated text coercion while propagating errors", () => {
    const formulas = ['=1/3', '=EXACT(A1,0.333333333333333)', '=A1&""',
      '=EXACT(1/0,"#DIV/0!")', '=EXACT("#N/A",NA())'];
    const original = { sheets: [{ id: "s", name: "Sheet1", cells: formulas.map((formula, row) =>
      ({ row, column: 0, formula, value: { kind: "blank" as const } })) }] };
    const cells = recalculateWorkbook(original, context, true).sheets[0]!.cells;
    expect(cells.map(cell => cell.value)).toEqual([
      { kind: "number", value: 1 / 3 }, { kind: "boolean", value: true },
      { kind: "string", value: "0.3333333333333333" },
      { kind: "error", value: "#DIV/0!" }, { kind: "error", value: "#N/A" }
    ]);
    expect(cells[0]!.cachedResult).toEqual({ kind: "number", value: 1 / 3 });
    expect(cells.map(cell => cell.formula)).toEqual(formulas);
    expect(original.sheets[0]!.cells.every(cell => cell.value.kind === "blank")).toBe(true);
  });
});

describe("logical-text-arguments", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
  };

  describe.each(["AND", "OR", "XOR"])("%s text arguments", name => {
    // Excel caches Boolean results for C47:E48 in IronCalc's LOGICAL/AND_OR_XOR.xlsx:
    // https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/LOGICAL/AND_OR_XOR.xlsx
    it.each([
      ['"TRUE"', true], ['"FALSE"', false],
      ['"true"', true], ['"FaLsE"', false],
      ['"TR"&"UE"', true], ['IF(TRUE,"FALSE","TRUE")', false],
      ['"TRUE",TRUE', name !== "XOR"], ['"FALSE",FALSE', false],
      ['"TRUE","FALSE"', name !== "AND"],
      ['"bad"', "#VALUE!"], ['"bad",TRUE', "#VALUE!"], ['"bad",FALSE', "#VALUE!"],
      ['TRUE,"bad"', "#VALUE!"], ['FALSE,"bad"', "#VALUE!"],
      ['"1",TRUE', "#VALUE!"], ['"0",FALSE', "#VALUE!"], ['"",TRUE', "#VALUE!"],
      ["TRUE", true], ["FALSE", false], ["1", true], ["0", false], ["-2", true],
      ["TRUE,FALSE", name !== "AND"], ["1,1", name !== "XOR"],
      ["A1", "#VALUE!"], ["A1:A2", "#VALUE!"], ["A1:A4", true],
      ["A1:A4,FALSE", name !== "AND"], ["A1:A5", name !== "AND"],
      ["A1,TRUE", true], ["A2,FALSE", false],
      ['{"bad",1}', true], ['{"bad"}', "#VALUE!"],
      ['"TRUE",1/0', "#DIV/0!"], ["A6,TRUE", "#N/A"]
    ] as const)("evaluates %s", (args, expected) => {
      const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Logic", cells: [
        { row: 0, column: 0, value: { kind: "string", value: "TRUE" } },
        { row: 1, column: 0, value: { kind: "string", value: "bad" } },
        { row: 2, column: 0, value: { kind: "blank" } },
        { row: 3, column: 0, value: { kind: "number", value: 1 } },
        { row: 4, column: 0, value: { kind: "boolean", value: false } },
        { row: 5, column: 0, value: { kind: "error", value: "#N/A" } },
        { row: 0, column: 1, formula: `=${name}(${args})`, value: { kind: "blank" } }
      ] }] }, context, true);
      expect(result.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual({
        kind: typeof expected === "boolean" ? "boolean" : "error", value: expected
      });
    });
  });
});

describe("rept", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  it.each([
    ['REPT("x",32768)', "error", "#VALUE!"],
    ['REPT("ab",16384)', "error", "#VALUE!"],
    ['IFERROR(REPT("x",32768),"too long")', "string", "too long"],
    ['LEN(REPT("x",32767))', "number", 32767],
    ['LEN(REPT("ab",16383))', "number", 32766],
    ['LEN(REPT("x",32767.9))', "number", 32767],
    ['LEN(REPT("é",20000))', "number", 20000],
    ['LEN(REPT("😀",32767))', "number", 32767],
    ['REPT("😀",32768)', "error", "#VALUE!"],
    ['REPT("",123456789)', "string", ""],
    ['REPT("x",0)', "string", ""],
    ['REPT("ab",2.9)', "string", "abab"],
    ['REPT("x",0.9)', "string", ""],
    ['REPT("x",-0.5)', "error", "#VALUE!"],
    ['REPT("",-1)', "error", "#VALUE!"],
    ['REPT(1/0,0)', "error", "#DIV/0!"],
    ['REPT("",1/0)', "error", "#DIV/0!"],
    ['REPT("x",NA())', "error", "#N/A"]
  ] as const)("calculates %s within the Excel character limit", (formula, kind, value) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
  });

  // IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // xlsx/tests/calc_tests/TEXT/REPT.xlsx, Sheet1!C16: REPT("Hwllo",123456789).
  // A small byte budget makes the unfixed path fail safely before allocating.
  it("rejects an Excel-invalid result before byte-budget admission or result copying", () => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula: '=REPT("Hwllo",123456789)', value: { kind: "blank" } }
    ] }] }, { ...context, limits: { ...context.limits, outputBytes: 1000, workbookWork: 1000 } }, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#VALUE!" });
  });
});

describe("t-text", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  it.each([
    ["T(12)", "string", ""], ["T(TRUE)", "string", ""], ["T(FALSE)", "string", ""],
    ["T(A1)", "string", ""], ["T(A2)", "string", ""], ["T(A3)", "string", ""],
    ['T("")', "string", ""], ['T("hello")', "string", "hello"],
    ["T(1/0)", "error", "#DIV/0!"], ["T(NA())", "error", "#N/A"],
    ["TYPE(T(A1))", "number", 2], ["TYPE(T(A2))", "number", 2],
    ["ISTEXT(T(A1))", "boolean", true], ["ISTEXT(T(A2))", "boolean", true],
    ["ISBLANK(T(A1))", "boolean", false], ["ISBLANK(T(A2))", "boolean", false],
    ["ISBLANK(A3)", "boolean", true], ["ISBLANK(T(A3))", "boolean", false]
  ] as const)("preserves the text result type of %s", (expression, kind, value) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, value: { kind: "number", value: 12 } },
      { row: 1, column: 0, value: { kind: "boolean", value: true } },
      { row: 0, column: 1, formula: `=${expression}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual({ kind, value });
  });
});

describe("valuetotext", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  it.each([
    ['12.56', '12.56'], ['"hello"', 'hello'], ['"hello",0', 'hello'],
    ['"hello",1', '"hello"'], ['"a"&CHAR(34)&"b",1', '"a""b"'], ['"",1', '""'],
    ['TRUE', 'TRUE'], ['FALSE,1', 'FALSE'], ['12.56,1', '12.56'],
    ['1/0', '#DIV/0!'], ['1/0,1', '#DIV/0!'], ['NA(),1', '#N/A'],
    ['"#N/A",1', '"#N/A"'], ['Z99', ''], ['Z99,1', ''],
    ['1/3', '0.333333333333333'], ['0.000000007123456', '0.000000007123456'],
    ['4200', '4200'], ['0', '0'], ['-12.56', '-12.56'],
    ['1E20', '1E+20'], ['1E-20', '1E-20'],
    ['"x",TRUE', '"x"'], ['"x","1"', '"x"'], ['"x",', 'x']
  ])("serializes VALUETOTEXT(%s) as text", (args, value) => {
    const formula = `=VALUETOTEXT(${args})`;
    const book = { sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" as const } }
    ] }] };
    const cell = recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!;
    expect(cell.value).toEqual({ kind: "string", value });
    expect(cell.cachedResult).toEqual(cell.value);
    expect(cell.formula).toBe(formula);
    expect(book.sheets[0]!.cells[0]!.value.kind).toBe("blank");
  });

  it.each([
    ['VALUETOTEXT(12,2)', '#VALUE!'], ['VALUETOTEXT(1/0,2)', '#VALUE!'],
    ['VALUETOTEXT(12,-1)', '#VALUE!'], ['VALUETOTEXT(12,"bad")', '#VALUE!'],
    ['VALUETOTEXT(12,NA())', '#N/A'], ['VALUETOTEXT(1/0,NA())', '#N/A'],
    ['VALUETOTEXT()', '#N/A'], ['VALUETOTEXT(1,0,0)', '#N/A'],
    ['VALUETOTEXT(REPT("a",32766),1)', '#VALUE!']
  ])("keeps invalid formats and arity as typed errors: %s", (source, value) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula: `=${source}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value });
  });

  it("keeps serialized errors distinct from errors and leaves numeric inputs unchanged", () => {
    const formulas = ['=1/0', '=VALUETOTEXT(A1)', '=ISERROR(B1)', '=ISTEXT(B1)',
      '=IFERROR(B1,"caught")', '=IFERROR(A1,"caught")', '=1/3', '=VALUETOTEXT(G1)',
      '=LEN(VALUETOTEXT(REPT("a",32765),1))'];
    const cells = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: formulas.map((formula, column) =>
      ({ row: 0, column, formula, value: { kind: "blank" as const } })) }] }, context, true).sheets[0]!.cells;
    expect(cells.map(cell => cell.value)).toEqual([
      { kind: "error", value: "#DIV/0!" }, { kind: "string", value: "#DIV/0!" },
      { kind: "boolean", value: false }, { kind: "boolean", value: true },
      { kind: "string", value: "#DIV/0!" }, { kind: "string", value: "caught" },
      { kind: "number", value: 1 / 3 }, { kind: "string", value: "0.333333333333333" },
      { kind: "number", value: 32767 }
    ]);
  });
});
