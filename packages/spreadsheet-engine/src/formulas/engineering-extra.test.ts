import { describe, expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";

describe("engineering-extra", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  it.each<[string, string | number]>([
    ['=CONVERT(1,"m","cm")',100], ['=CONVERT(32,"F","C")',0], ['=CONVERT(3,"Yibyte","bit")',3*2**83],
    ['=HEXREP(1.5)','0x1.8p+0'], ['=HEXREP(0)','0x0p+0'], ['=INVSUMINV(12,6)',4]
  ])("evaluates original engineering fixture %s",(formula,value)=> {
    const result = recalculateWorkbook({sheets:[{id:'s',name:'Sheet',cells:[{row:0,column:0,formula,formulaDirty:true,value:{kind:'number',value:0}}]}]},context);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({kind:typeof value==='string'?'string':'number',value});
  });
});

describe("engineering-extra-independent", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  function calculate(formula: string) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "number", value: 0 } }
    ] }] }, context).sheets[0]!.cells[0]!.value;
  }
  it.each<[string, number | string]>([
    ['=CONVERT(90,"min","hr")', 1.5],
    ['=CONVERT(1.5,"hr","min")', 90],
    ['=CONVERT(90,"mn","hr")', 1.5],
    ['=CONVERT(90,"min","mn")', 90],
    ['=CONVERT(90,"mn","min")', 90],
    ['=CONVERT(1,"min","sec")', 60],
    ['=CONVERT(1,"min","in")', '#N/A'],
    ['=CONVERT(1,"in","min")', '#N/A'],
    ['=CONVERT(1,"m","mm")', 1000],
    ['=CONVERT(0,"m","g")', '#N/A'],
    ['=CONVERT(1,"unknown","m")', '#N/A'],
    ['=CONVERT(1,"byte","Yibyte")', 2 ** -80],
    ['=CONVERT(33554432,"byte","Mibyte")', 32],
    ['=CONVERT(32,"Mibyte","byte")', 33554432],
    ['=CONVERT(1,"Mbyte","Mibyte")', 1000000 / 1048576],
    ['=CONVERT(1,"Mibyte","Mbyte")', 1048576 / 1000000],
    ['=CONVERT(8,"Mibit","Mibyte")', 1],
    ['=CONVERT(1,"Mibyte","m")', '#N/A'],
    ['=CONVERT(1,"Yibyte","byte")', 2 ** 80],
    ['=CONVERT(-1,"K","K")', '#NUM!'],
    ['=CONVERT(-273.15,"C","K")', 0],
    ['=CONVERT(1,"m","dam")', '#N/A'],
    ['=CONVERT(1,"em","m")', 10],
    ['=CONVERT(1e308,"Ym","Ym")', '#NUM!'],
    ['=HEXREP(FLT.NEXTAFTER(0,"+"))', '0x0.0000000000001p-1022'],
    ['=HEXREP(FLT.MIN()/2)', '0x0.8p-1022'],
    ['=HEXREP(-FLT.NEXTAFTER(0,"+"))', '-0x0.0000000000001p-1022'],
    ['=HEXREP(-0)', '0x0p+0'],
    ['=HEXREP(1/0)', '#DIV/0!'],
    ['=INVSUMINV()', '#VALUE!'],
    ['=INVSUMINV("12",TRUE)', '#VALUE!'],
    ['=INVSUMINV(0,-1)', '#VALUE!'],
    ['=INVSUMINV(1,1/0)', '#DIV/0!'],
    ['=INVSUMINV(1e308,1e308)', 5e307],
    ['=INVSUMINV(FLT.NEXTAFTER(0,"+"))', 0],
    ['=CONVERT(1,"tsp","Pica3")', 112265.99999999997],
    ['=CONVERT(1,"tsp","Pica^3")', 112265.99999999997],
    ['=CONVERT(1,"tsp","Picapt3")', 112265.99999999997],
    ['=CONVERT(1,"tsp","Picapt^3")', 112265.99999999997],
    ['=INVSUMINV(-1,1/0)', '#DIV/0!'],
    ['=INVSUMINV(0,-1,1/0)', '#DIV/0!'],
    ['=INVSUMINV(-1,NA())', '#N/A'],
  ])("independent engineering source/oracle case %s", (formula, expected) => {
    expect(calculate(formula)).toEqual({
      kind: typeof expected === "string" ? expected.startsWith("#") ? "error" : "string" : "number", value: expected
    });
  });
});

describe("base-conversion-ranges", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  it.each([
    '=HEX2BIN("FFF")', '=HEX2BIN("200")', '=HEX2BIN(200)', '=HEX2BIN("200",10)',
    '=HEX2OCT("20000000")', '=HEX2OCT(20000000)', '=HEX2OCT("20000000",10)',
    '=OCT2BIN("77777")', '=OCT2BIN("1000")', '=OCT2BIN(1000)',
    '=OCT2BIN("4000000000")', '=OCT2BIN("7777776777")', '=OCT2BIN(7777776777,10)',
    '=DEC2BIN(-513)', '=DEC2BIN(512)', '=DEC2OCT(-536870913)', '=DEC2OCT(536870912)'
  ])("rejects values outside the signed destination range: %s", formula => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#NUM!" });
  });

  it.each([
    ['=HEX2BIN("1FF")', "111111111"], ['=HEX2OCT("1FFFFFFF")', "3777777777"],
    ['=OCT2BIN("777")', "111111111"], ['=OCT2BIN("7777777777")', "1111111111"],
    ['=OCT2BIN("7777777000")', "1000000000"], ['=OCT2BIN("7777777001")', "1000000001"],
    ['=OCT2BIN("7777777000",1)', "1000000000"], ['=OCT2BIN("777",10)', "0111111111"],
    ['=HEX2BIN("0",10)', "0000000000"], ['=HEX2OCT("1",10)', "0000000001"],
    ['=DEC2BIN(-512)', "1000000000"], ['=DEC2BIN(511)', "111111111"],
    ['=DEC2OCT(-536870912)', "4000000000"], ['=DEC2OCT(536870911)', "3777777777"],
    ['=BIN2OCT("1000000000")', "7777777000"], ['=BIN2HEX("1000000000")', "FFFFFFFE00"],
    ['=OCT2HEX("4000000000")', "FFE0000000"]
  ])("preserves valid boundaries, negative words and padding: %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value: expected });
  });
});

describe("bitwise-numeric-text", () => {
  it.each([
    ["BITAND", 72], ["BITOR", 507], ["BITXOR", 435]
  ] as const)("includes numeric text in %s operands", (name, expected) => {
    const cases = [
      [`=${name}("123",456)`, expected],
      [`=${name}(123,"456")`, expected],
      [`=${name}(A1,A2)`, expected],
      [`=${name}(A1:A4)`, expected],
      [`=${name}({"123",456})`, expected],
      [`=${name}("123.9",456)`, expected],
      [`=${name}("-1",456)`, "#VALUE!"],
      [`=${name}("4503599627370497",456)`, "#VALUE!"],
      [`=${name}("-1",NA())`, "#N/A"],
      [`=${name}("4294967296",4294967296)`, name === "BITXOR" ? 0 : 4294967296]
    ] as const;
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "123" } },
      { row: 1, column: 0, value: { kind: "number", value: 456 } },
      { row: 2, column: 0, value: { kind: "string", value: "ignored" } },
      ...cases.map(([formula], row) => ({ row, column: 1, formula, value: { kind: "blank" as const } }))
    ] }] }, {
      signal: new AbortController().signal, own() {},
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    for (const [row, [formula, value]] of cases.entries()) {
      expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)?.value, formula)
        .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
    }
  });
});

describe("decimal-blanks", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  // Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // ENGINEERING/NUMBER_SYSTEMS.xlsx, Decimal!C19:G19 (blank A19, remapped to A7 here).
  it.each(["DEC2BIN", "DEC2HEX", "DEC2OCT"])("converts blank operands to text zero in %s", name => {
    const cases = [
      [`${name}(A7)`, "string", "0"],
      [`${name}(B7)`, "string", "0"],
      [`${name}(A7,7)`, "string", "0000000"],
      [`${name}(B7,7)`, "string", "0000000"],
      [`${name}(0)`, "string", "0"],
      [`${name}(A7,0)`, "error", "#NUM!"],
      [`${name}(A7,11)`, "error", "#NUM!"],
      [`${name}(TRUE)`, "error", "#VALUE!"],
      [`${name}(FALSE)`, "error", "#VALUE!"],
      [`${name}(A7,TRUE)`, "error", "#VALUE!"],
      [`${name}("")`, "error", "#VALUE!"],
      [`${name}("invalid")`, "error", "#VALUE!"],
      [`${name}(NA())`, "error", "#N/A"],
      [`${name}(A7,NA())`, "error", "#N/A"]
    ] as const;
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 6, column: 1, value: { kind: "blank" } },
      ...cases.map(([formula], row) => ({ row, column: 2, formula: `=${formula}`, value: { kind: "blank" as const } }))
    ] }] }, context, true);
    for (const [row, [formula, kind, value]] of cases.entries()) {
      expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 2), formula)
        .toMatchObject({ formula: `=${formula}`, value: { kind, value } });
    }
  });

  it.each([
    ["DEC2BIN(511)", "string", "111111111"],
    ["DEC2BIN(-512)", "string", "1000000000"],
    ["DEC2BIN(512)", "error", "#NUM!"],
    ["DEC2BIN(-513)", "error", "#NUM!"],
    ["DEC2HEX(255)", "string", "FF"],
    ["DEC2HEX(2^39-1)", "string", "7FFFFFFFFF"],
    ["DEC2HEX(-2^39)", "string", "8000000000"],
    ["DEC2HEX(2^39)", "error", "#NUM!"],
    ["DEC2HEX(-2^39-1)", "error", "#NUM!"],
    ["DEC2OCT(8)", "string", "10"],
    ["DEC2OCT(2^29-1)", "string", "3777777777"],
    ["DEC2OCT(-2^29)", "string", "4000000000"],
    ["DEC2OCT(2^29)", "error", "#NUM!"],
    ["DEC2OCT(-2^29-1)", "error", "#NUM!"],
    ['BIN2DEC(" 1")', "error", "#NUM!"],
    ['BIN2DEC("2")', "error", "#NUM!"],
    ['OCT2DEC("8")', "error", "#NUM!"],
    ['HEX2DEC("G")', "error", "#NUM!"]
  ] as const)("preserves radix and numeric bounds in %s", (formula, kind, value) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
  });
});

describe("convert-dimensional-prefixes", () => {
  it.each([
    ['CONVERT(1000,"cm3","l")', 1],
    ['CONVERT(1000,"cm^3","l")', 1],
    ['CONVERT(1,"l","cm3")', 1000],
    ['CONVERT(1,"l","cm^3")', 1000],
    ['CONVERT(10000,"cm2","m2")', 1],
    ['CONVERT(10000,"cm^2","m^2")', 1],
    ['CONVERT(1,"m2","cm2")', 10000],
    ['CONVERT(1,"m^2","cm^2")', 10000],
    ['CONVERT(1,"km2","m2")', 1000000],
    ['CONVERT(1,"km^3","m^3")', 1000000000],
    ['CONVERT(1,"cm2","mm^2")', 100],
    ['CONVERT(1,"cm^3","mm3")', 1000],
    ['CONVERT(1,"ml","cm3")', 1],
    ['CONVERT(1,"cm^3","ml")', 1],
    ['CONVERT(1000,"ml","l")', 1],
    ['CONVERT(1,"kl","l")', 1000],
    ['CONVERT(1,"har","m2")', 10000],
    ['CONVERT(1,"ha","m2")', 10000],
    ['CONVERT(100,"cm","m")', 1],
    ['CONVERT(1,"kg","g")', 1000]
  ] as const)("applies dimensional prefixes in %s", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, 8) });
  });
});

describe("convert-energy", () => {
  // Excel's saved CONVERT reference uses 1.602176487e-19 joules per electron-volt.
  // Scale tiny results before comparing so an absolute tolerance cannot hide errors.
  it.each([
    ['CONVERT(1,"eV","J")*1e19', 1.602176487],
    ['CONVERT(1e20,"eV","J")', 16.02176487],
    ['CONVERT(1.602176487e-19,"J","eV")', 1],
    ['CONVERT(1,"keV","J")*1e16', 1.602176487],
    ['CONVERT(1.602176487e-16,"J","keV")', 1],
    ['CONVERT(-1e20,"eV","J")', -16.02176487],
    ['CONVERT(0,"eV","J")', 0],
    ['CONVERT(1,"keV","eV")', 1000]
  ] as const)("converts electron-volt energy with Excel's scale: %s", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Energy", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "number", value: 0 } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({
      kind: "number", value: expect.closeTo(expected, 12)
    });
  });
});

describe("convert-time-aliases", () => {
  // Excel documents d/day and s/sec as interchangeable time units.
  it.each([
    ['CONVERT(1,"hr","s")', 3600],
    ['CONVERT(1,"d","sec")', 86400],
    ['CONVERT(60,"s","mn")', 1],
    ['CONVERT(86400,"sec","d")', 1],
    ['CONVERT(1,"d","s")', 86400],
    ['CONVERT(86400,"s","d")', 1],
    ['CONVERT(1,"hr","sec")', 3600],
    ['CONVERT(1,"day","sec")', 86400],
    ['CONVERT(1,"day","d")', 1],
    ['CONVERT(1,"d","day")', 1],
    ['CONVERT(1,"sec","s")', 1],
    ['CONVERT(1,"s","sec")', 1],
    ['CONVERT(60,"sec","min")', 1],
    ['CONVERT(0,"s","d")', 0],
    ['CONVERT(-1,"d","s")', -86400]
  ] as const)("converts Excel time units in %s", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Time", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "number", value: -999 } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells[0]!).toMatchObject({
      formula: `=${formula}`, value: { kind: "number", value: expect.closeTo(expected, 8) }
    });
  });
});

describe("gestep-delta", () => {
  it.each(["GESTEP", "DELTA"])("%s rejects Boolean arguments and preserves numeric coercion and errors", name => {
    const cases = [
      ...["TRUE", "FALSE", "A1", "A2", "1=1"].flatMap(value => [
        [`${value},1`, "#VALUE!"], [`1,${value}`, "#VALUE!"], [value, "#VALUE!"]
      ] as const),
      ["5,4", name === "GESTEP" ? 1 : 0], ["4,4", 1], ["3,4", 0],
      ["4", name === "GESTEP" ? 1 : 0], ["0", 1], ["-1", 0],
      ["0,", 1], ["A3,0", 1], ['"4",4', 1], ["A4,4", 1],
      ["1/0,1", "#DIV/0!"], ["1,1/0", "#DIV/0!"], ["NA()", "#N/A"],
      ['"invalid",1', "#VALUE!"], ['1,"invalid"', "#VALUE!"]
    ] as const;
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, value: { kind: "boolean", value: true } },
      { row: 1, column: 0, value: { kind: "boolean", value: false } },
      { row: 3, column: 0, value: { kind: "string", value: "4" } },
      ...cases.map(([args], row) => ({ row, column: 1, formula: `=${name}(${args})`, value: { kind: "blank" as const } })),
      { row: 0, column: 2, formula: "=ERROR.TYPE(B1)", value: { kind: "blank" } },
      { row: 1, column: 2, formula: '=IFERROR(B1,"invalid")', value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" }
    }, true);
    for (const [row, [args, expected]] of cases.entries()) {
      expect(result.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)!.value, `${name}(${args})`).toEqual(
        typeof expected === "number" ? { kind: "number", value: expected } : { kind: "error", value: expected }
      );
    }
    expect(result.sheets[0]!.cells.filter(cell => cell.column === 2).map(cell => cell.value)).toEqual([
      { kind: "number", value: 3 }, { kind: "string", value: "invalid" }
    ]);
  });
});
