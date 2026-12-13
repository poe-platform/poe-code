import { describe, expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

describe("aggregate", () => {
  it.each([400, 500])("AGGREGATE keeps approved invoices when a price is pending (%s)", amount => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Invoices", cells: [
      { row: 0, column: 0, value: { kind: "number", value: amount } },
      { row: 1, column: 0, value: { kind: "number", value: 250 } },
      { row: 2, column: 0, value: { kind: "blank" }, formula: "=NA()" },
      { row: 0, column: 1, value: { kind: "blank" }, formula: "=AGGREGATE(9,6,A1:A3)" },
      { row: 1, column: 1, value: { kind: "blank" }, formula: "=IFERROR(B1,0)" },
      { row: 2, column: 1, value: { kind: "blank" }, formula: "=A1+A2" },
      { row: 3, column: 1, value: { kind: "blank" }, formula: "=AGGREGATE(9,4,A1:A3)" }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells.filter(c => c.column === 1).map(c => c.value)).toEqual([
      ...Array.from({ length: 3 }, () => ({ kind: "number", value: amount + 250 })),
      { kind: "error", value: "#N/A" }
    ]);
  });

  it.each([[0, "#N/A"], [1, "#N/A"], [2, 650], [3, 400], [4, "#N/A"], [5, "#N/A"], [6, 1300], [7, 1050]] as const)("AGGREGATE option %s handles hidden rows, errors and nested totals", (option, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Invoices", rows: [{ index: 1, hidden: true }], cells: [
      { row: 0, column: 0, value: { kind: "number", value: 400 } },
      { row: 1, column: 0, value: { kind: "number", value: 250 } },
      { row: 2, column: 0, value: { kind: "error", value: "#N/A" } },
      { row: 3, column: 0, value: { kind: "blank" }, formula: "=SUBTOTAL(9,A1:A2)" },
      { row: 0, column: 1, value: { kind: "blank" }, formula: `=AGGREGATE(9,${option},A1:A4)` }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells.find(c => c.column === 1)?.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  });
});

describe("aggregate-text", () => {
  it.each([
    ['COUNT("2")', 1], ['COUNT(1,"2",3)', 3], ['COUNT("x")', "#VALUE!"],
    ['COUNT(1,"x",2)', "#VALUE!"], ['SUM(1,"x",2)', "#VALUE!"],
    ['AVERAGE(1,"x",2)', "#VALUE!"], ['SUM(1,"2",3)', 6], ['AVERAGE(1,"6",2)', 3],
    ['COUNT(1,2)', 2], ['COUNT(A1)', 0], ['SUM(A1)', 0], ['AVERAGE(A1)', "#DIV/0!"],
    ['COUNT(A2)', 0], ['SUM(A2)', 0], ['AVERAGE(A2)', "#DIV/0!"],
    ['COUNT(A1:A3)', 1], ['SUM(A1:A3)', 4], ['AVERAGE(A1:A3)', 4],
    ['COUNT({"x",4})', 1], ['SUM({"x",4})', 4], ['AVERAGE({"x",4})', 4],
    ['COUNT(1/0)', 0], ['COUNTA("x")', 1], ['AVERAGEA("x",2)', "#VALUE!"],
    ['MINA(4,9,"-10")', -10], ['MAXA(4,9,"10")', 10],
    ['MINA(1,"Hola")', "#VALUE!"], ['MAXA(-1,"Hola")', "#VALUE!"],
    ['AVERAGEA(40,"6"&"0")', 50], ['AVERAGEA(40,"60")*5', 250],
    ['VARA(2,"6")', 8], ['VARPA(2,"6")', 4],
    ['STDEVA(2,"2")', 0], ['STDEVPA(2,"6")', 2],
    ['AVERAGEA(A2,4)', 2], ['MINA(A2,4)', 0], ['MAXA(A2,-1)', 0],
    ['AVERAGEA(A1:A3)', 4 / 3],
    ['AVERAGEA(TRUE(),3)', 2], ['COUNTA("2","x",FALSE())', 3],
    ['PRODUCT("2",3)', 6], ['PRODUCT("x",3)', "#VALUE!"],
  ] as const)("evaluates direct and referenced aggregate text in %s", (expression, value) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "x" } },
      { row: 1, column: 0, value: { kind: "string", value: "2" } },
      { row: 2, column: 0, value: { kind: "number", value: 4 } },
      { row: 0, column: 1, formula: `=${expression}`, value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells.at(-1)!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
  });
});

describe("grouped-aggregates", () => {
  it.each(["SUM", "PRODUCT"])("preserves %s argument grouping and implicit intersection", name => {
    const union = name === "SUM" ? 5 : 6, nested = name === "SUM" ? 9 : 24;
    const cases = [
      ["(A51,A52)", union], ["((A51,A52))", "#VALUE!"],
      ["(A51,(A52,A53))", nested], ["((A51,A52),A53)", nested],
      ["(A51:A52)", "#VALUE!"], ["((A51:A52))", "#VALUE!"],
      ["(A51+A52)", 5], ["A51:A52", union]
    ] as const;
    const book = recalculateWorkbook({ sheets: [{ id: "S", name: "S", cells: [
      ...cases.map(([arg], row) => ({ row, column: 0, formula: `=${name}(${arg})`, value: { kind: "number" as const, value: 999 } })),
      ...[2, 3, 4].map((value, index) => ({ row: 50 + index, column: 0, value: { kind: "number" as const, value } })),
      ...[50, 51].map(row => ({ row, column: 1, formula: `=${name}((A51:A52))`, value: { kind: "number" as const, value: 999 } }))
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    for (const [row, [arg, value]] of cases.entries()) {
      expect(book.sheets[0]!.cells[row]!.value, `${name}(${arg})`).toEqual({
        kind: typeof value === "number" ? "number" : "error", value
      });
    }
    for (const [row, value] of [[50, 2], [51, 3]] as const) {
      expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)!.value).toEqual({ kind: "number", value });
    }
  });
});

describe("math-grouping", () => {
  it.each([
    ["GCD", 1], ["LCM", 6], ["MULTINOMIAL", 10], ["SUMSQ", 13],
    ["SUMA", 5], ["HYPOT", 3.6055512754639891], ["G_PRODUCT", 6],
    ["INVSUMINV", 1.2000000000000002], ["BITAND", 2], ["BITOR", 3],
    ["BITXOR", 1], ["IMSUM", "5"], ["IMPRODUCT", "6"]
  ] as const)("preserves scalar grouping in %s arguments", (name, ungrouped) => {
    const args = ["(A501:A502)", "GroupedRange", "((A501,A502))", "DirectSet"];
    const book = recalculateWorkbook({
      names: [
        { name: "GroupedRange", expression: "=(Cases!$A$501:$A$502)" },
        { name: "DirectSet", expression: "=(Cases!$A$501,Cases!$A$502)" }
      ],
      sheets: [{ id: "S", name: "Cases", cells: [
        ...args.map((arg, row) => ({ row, column: 0, formula: `=${name}(${arg})`, value: { kind: "number" as const, value: 999 } })),
        ...[2, 3].map((value, i) => ({ row: 500 + i, column: 0, value: { kind: "number" as const, value } }))
      ] }]
    }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    for (const [row, arg] of args.entries()) {
      expect(book.sheets[0]!.cells[row]!.value, `${name}(${arg})`)
        .toEqual(row === 3 ? { kind: typeof ungrouped === "string" ? "string" : "number", value: ungrouped } : { kind: "error", value: "#VALUE!" });
    }
  });
});

describe("named-aggregates", () => {
  it("retains grouping through named aggregate arguments and aliases", () => {
    const definitions = [
      ["DirectSet", "=(Cases!$A$51,Cases!$A$52)"],
      ["GroupedSet", "=((Cases!$A$51,Cases!$A$52))"],
      ["GroupedRange", "=(Cases!$A$51:$A$52)"],
      ["AliasGroupedSet", "=GroupedSet"], ["AliasDirectSet", "=DirectSet"],
      ["Cycle", "=Cycle"], ["MissingSheet", "=Missing!GroupedSet"]
    ] as const;
    const cases = [
      [0, 0, "=SUM(DirectSet)", 5], [1, 0, "=PRODUCT(DirectSet)", 6],
      [2, 0, "=SUM(GroupedSet)", "#VALUE!"], [3, 0, "=PRODUCT(GroupedSet)", "#VALUE!"],
      [4, 0, "=SUM(GroupedRange)", "#VALUE!"], [5, 0, "=PRODUCT(GroupedRange)", "#VALUE!"],
      [6, 0, "=SUM(AliasGroupedSet)", "#VALUE!"], [7, 0, "=SUM(AliasDirectSet)", 5],
      [8, 0, "=SUM(Cycle)", "#NAME?"], [9, 0, "=PRODUCT(MissingSheet)", "#NAME?"],
      [50, 1, "=SUM(GroupedRange)", 2], [51, 2, "=PRODUCT(GroupedRange)", 3]
    ] as const;
    const book = recalculateWorkbook({
      names: definitions.map(([name, expression]) => ({ name, expression, position: { sheet: "S", row: 0, column: 0 } })),
      sheets: [{ id: "S", name: "Cases", cells: [
        ...cases.map(([row, column, formula]) => ({ row, column, formula, value: { kind: "number" as const, value: 999 } })),
        ...[2, 3, 4].map((value, index) => ({ row: 50 + index, column: 0, value: { kind: "number" as const, value } }))
      ] }]
    }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    for (const [row, column, formula, value] of cases) {
      expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!.value, formula)
        .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
    }
  });
});

describe("nested-grouped-aggregates", () => {
  // BIFF permits explicit PtgParen set members that the native text parser rejects.
  it.each([
    ["SUM", "#VALUE!", "#VALUE!"], ["PRODUCT", "#VALUE!", "#VALUE!"],
    ["AVERAGE", "#VALUE!", "#VALUE!"], ["COUNT", 1, 1], ["COUNTA", 2, 2],
    ["AND", "#VALUE!", "#VALUE!"], ["CONCAT", "#VALUE!", "#VALUE!"],
    ["ARRAY", "#VALUE!", 4]
  ] as const)("retains explicit grouped set members in %s", (name, left, right) => {
    const args = ["(((A51,A52)),A53)", "(A53,((A51,A52)))"];
    const book = recalculateWorkbook({ sheets: [{ id: "S", name: "Cases", cells: [
      ...args.map((arg, row) => ({ row, column: 0, formula: `=${name}(${arg})`, value: { kind: "number" as const, value: 999 } })),
      ...[2, 3, 4].map((value, i) => ({ row: 50 + i, column: 0, value: { kind: "number" as const, value } }))
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    for (const [row, value] of [left, right].entries()) {
      expect(book.sheets[0]!.cells[row]!.value, `${name}(${args[row]})`)
        .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
    }
  });
});

describe("statistical-grouping", () => {
  it.each([
    ["AVERAGE", 2.5], ["MIN", 2], ["MAX", 3], ["COUNT", 2],
    ["COUNTA", 2], ["STDEV", Math.SQRT1_2], ["VAR", 0.5], ["MEDIAN", 2.5],
    ["SUBTOTAL", 2.5, 1], ["SUBTOTAL", 2, 2], ["SUBTOTAL", 2, 3],
    ["SUBTOTAL", 3, 4], ["SUBTOTAL", 2, 5], ["SUBTOTAL", 6, 6],
    ["SUBTOTAL", Math.SQRT1_2, 7], ["SUBTOTAL", 0.5, 8],
    ["SUBTOTAL", 5, 9], ["SUBTOTAL", 0.5, 10], ["SUBTOTAL", 0.25, 11]
  ] as const)("preserves scalar grouping in %s arguments", (name, ungrouped, code?: number) => {
    const args = ["(A51:A52)", "GroupedRange", "((A51,A52))", "DirectSet"];
    const book = recalculateWorkbook({
      names: [
        { name: "GroupedRange", expression: "=(Cases!$A$51:$A$52)" },
        { name: "DirectSet", expression: "=(Cases!$A$51,Cases!$A$52)" }
      ],
      sheets: [{ id: "S", name: "Cases", cells: [
        ...args.map((arg, row) => ({ row, column: 0, formula: `=${name}(${code === undefined ? "" : `${code},`}${arg})`, value: { kind: "number" as const, value: 999 } })),
        ...[2, 3].map((value, i) => ({ row: 50 + i, column: 0, value: { kind: "number" as const, value } }))
      ] }]
    }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    const grouped = name === "COUNT" || code === 2 ? 0 : name === "COUNTA" || code === 3 ? 1 : "#VALUE!";
    for (const [row, arg] of args.entries()) {
      const value = row === 3 ? ungrouped : grouped;
      expect(book.sheets[0]!.cells[row]!.value, `${name}(${arg})`)
        .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
    }
  });
});

describe("variadic-grouping", () => {
  it.each([
    ["AND", { kind: "boolean", value: true }], ["OR", { kind: "boolean", value: true }],
    ["XOR", { kind: "boolean", value: false }], ["CONCAT", { kind: "string", value: "23" }],
    ["CONCATENATE", { kind: "string", value: "23" }], ["TEXTJOIN", { kind: "string", value: "2-3" }],
    ["ARRAY", { kind: "number", value: 2 }], ["SIMTABLE", { kind: "number", value: 2 }]
  ] as const)("preserves scalar grouping in %s arguments", (name, ungrouped) => {
    const args = ["(A51:A52)", "GroupedRange", "((A51,A52))", "DirectSet"];
    const book = recalculateWorkbook({
      names: [
        { name: "GroupedRange", expression: "=(Cases!$A$51:$A$52)" },
        { name: "DirectSet", expression: "=(Cases!$A$51,Cases!$A$52)" }
      ],
      sheets: [{ id: "S", name: "Cases", cells: [
        ...args.map((arg, row) => ({ row, column: 0,
          formula: `=${name}(${name === "TEXTJOIN" ? '"-",TRUE,' : ""}${arg})`,
          value: { kind: "number" as const, value: 999 } })),
        ...[2, 3].map((value, i) => ({ row: 50 + i, column: 0, value: { kind: "number" as const, value } }))
      ] }]
    }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    for (const [row, arg] of args.entries()) {
      expect(book.sheets[0]!.cells[row]!.value, `${name}(${arg})`)
        .toEqual(row === 3 ? ungrouped : { kind: "error", value: "#VALUE!" });
    }
  });
});

describe("countif-error", () => {
  it.each([
    ["COUNTIF(A1:A7,NA())", 2],
    ["COUNTIF(A1:A7,A2)", 2],
    ["COUNTIF(A1:A7,1/0)", 1],
    ["COUNTIF(A1:A7,#VALUE!)", 0],
    ["COUNTIF(A1:A7,500)", 1],
    ['COUNTIF(A1:A7,">0")', 2],
    ['COUNTIF(A1:A7,"pending")', 1],
    ["COUNTIF(#REF!,NA())", "#REF!"],
    ["SUMIF(A1:A7,NA())", "#N/A"],
    ["AVERAGEIF(A1:A7,NA())", "#N/A"]
  ] as const)("evaluates %s with mixed values and errors", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Invoices", cells: [
      { row: 0, column: 0, value: { kind: "number", value: 500 } },
      { row: 1, column: 0, value: { kind: "blank" }, formula: "=NA()" },
      { row: 2, column: 0, value: { kind: "number", value: 125 } },
      { row: 3, column: 0, value: { kind: "blank" }, formula: "=1/0" },
      { row: 4, column: 0, value: { kind: "error", value: "#N/A" } },
      { row: 5, column: 0, value: { kind: "string", value: "#N/A" } },
      { row: 6, column: 0, value: { kind: "string", value: "pending" } },
      { row: 0, column: 1, value: { kind: "blank" }, formula: `=${formula}` }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells.find(cell => cell.column === 1)?.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  });

  it.each([
    ['COUNTIF(A2:A6,"<>OK")', 3],
    ['COUNTIFS(A2:A6,"<>OK")', 3],
    ['COUNTIF(A2:A6,"OK")', 2],
    ['COUNTIFS(A2:A6,"OK")', 2],
    ['COUNTIF(A3,"<>OK")', 1],
    ['COUNTIFS(A3,"<>OK")', 1],
    ['COUNTIF(A6,"<>OK")', 1],
    ['COUNTIFS(A6,"<>OK")', 1],
    ['COUNTIF(A2:A6,"<>")', 5],
    ['COUNTIFS(A2:A6,"<>")', 5],
    ['COUNTIFS(A2:A6,"<>OK",B2:B6,">1")', 2],
    ['COUNTIFS(B2:B6,">1",A2:A6,"<>OK")', 2],
    ['COUNTIFS(A2:A6,"<>OK",B2:B6,"=1")', 1],
    ['COUNTIFS(A2:A6,"<>OK",B2:B6,">3")', 0],
    ['COUNTIFS(A2:A6,"OK",B2:B6,">1")', 1],
    ['SUMIF(A2:A6,"<>OK")', "#N/A"],
    ['AVERAGEIF(A2:A6,"<>OK")', "#N/A"],
    ['SUMIFS(A2:A6,B2:B6,">1")', "#DIV/0!"],
    ['AVERAGEIFS(A2:A6,B2:B6,">1")', "#DIV/0!"],
    ['SUMIF(A2:A6,"<>OK",B2:B6)', 6],
    ['AVERAGEIF(A2:A6,"<>OK",B2:B6)', 2],
    ['SUMIFS(B2:B6,A2:A6,"<>OK")', 6],
    ['AVERAGEIFS(B2:B6,A2:A6,"<>OK")', 2],
    ['COUNTIF(#REF!,"<>OK")', "#REF!"],
    ['COUNTIFS(#REF!,"<>OK")', "#REF!"],
    ['COUNTIFS(A2:A6,"<>OK",B2:B5,">1")', "#VALUE!"],
    ['COUNTIFS(A2:A6,"<>OK",B2:B6)', "#VALUE!"]
  ] as const)("evaluates %s when matching statuses include errors", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Statuses", cells: [
      { row: 1, column: 0, value: { kind: "string", value: "OK" } },
      { row: 2, column: 0, value: { kind: "error", value: "#N/A" } },
      { row: 3, column: 0, value: { kind: "string", value: "Pending" } },
      { row: 4, column: 0, value: { kind: "string", value: "OK" } },
      { row: 5, column: 0, value: { kind: "error", value: "#DIV/0!" } },
      { row: 1, column: 1, value: { kind: "number", value: 1 } },
      { row: 2, column: 1, value: { kind: "number", value: 1 } },
      { row: 3, column: 1, value: { kind: "number", value: 2 } },
      { row: 4, column: 1, value: { kind: "number", value: 2 } },
      { row: 5, column: 1, value: { kind: "number", value: 3 } },
      { row: 1, column: 4, value: { kind: "blank" }, formula: `=${formula}` }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells.find(cell => cell.column === 4)?.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  });
});
