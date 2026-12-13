import { describe, expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";
import { defaultSsconvertLimits } from "../engine.js";

describe("math-functions", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  function evaluate(formula: string) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [{ row: 0, column: 0, formula,
      formulaDirty: true, value: { kind: "number", value: 0 } }] }] }, context).sheets[0]!.cells[0]!.value;
  }
  it.each<[string, number]>([
    ['=ABS(-9)', 9], ['=SIGN(-9)', -1], ['=PI()', Math.PI], ['=SQRT(81)', 9], ['=INT(-2.1)', -3],
    ['=CEIL(-2.1)', -2], ['=CEILING(-2.1)', -3], ['=FLOOR(-2.1)', -2], ['=MOD(-7,3)', 2],
    ['=QUOTIENT(-7,3)', -2], ['=POWER(-8,1,3)', -2], ['=ROUND(-2.5)', -3], ['=ROUND(1.005,2)', 1.01],
    ['=ROUNDUP(-1.21,1)', -1.3], ['=ROUNDDOWN(-1.29,1)', -1.2], ['=TRUNC(-1.29,1)', -1.2],
    ['=EVEN(-2.1)', -4], ['=ODD(0)', 1], ['=MROUND(8,3)', 9], ['=FACT(6)', 720],
    ['=FACTDOUBLE(7)', 105], ['=COMBIN(8,3)', 56], ['=COMBINA(3,2)', 6], ['=FIB(12)', 144],
    ['=GCD(24,36,18)', 6], ['=LCM(4,6)', 12], ['=MULTINOMIAL(2,3,1)', 60],
    ['=SUMSQ(3,4)', 25], ['=SUMA(2,TRUE,"ignored")', 3], ['=SUMPRODUCT({2,3},{4,5})', 23],
    ['=SUMX2MY2({3,4},{1,2})', 20], ['=SUMX2PY2({3,4},{1,2})', 30], ['=SUMXMY2({3,4},{1,2})', 8],
    ['=SERIESSUM(2,0,1,{1,2,3})', 17], ['=SERIESSUM(0,1,2,{1,2,3})', 0],
    ['=SERIESSUM(0,2,-1,{1,2})', 0], ['=SERIESSUM(2,0,1,{1,1,0.5})', 5], ['=SERIESSUM(2,0,1,{1,"2"})', 5], ['=HYPOT(3,4)', 5], ['=AGM(4,4)', 4],
    ['=LOG(100)', 2], ['=LOG2(8)', 3], ['=LOG10(1000)', 3], ['=ILOG(99,10)', 1],
    ['=LN(1)', 0], ['=LN1P(0)', 0], ['=EXP(0)', 1], ['=EXPM1(0)', 0],
    ['=SINPI(2)', 0], ['=COSPI(3)', -1], ['=TANPI(1)', 0], ['=COTPI(.5)', 0],
    ['=SIN(0)', 0], ['=COS(0)', 1], ['=TAN(0)', 0], ['=ASIN(0)', 0], ['=ACOS(1)', 0],
    ['=ATAN(0)', 0], ['=ASINH(0)', 0], ['=ACOSH(1)', 0], ['=ATANH(0)', 0],
    ['=SINH(0)', 0], ['=COSH(0)', 1], ['=TANH(0)', 0], ['=SECH(0)', 1],
    ['=DEGREES(PI())', 180], ['=RADIANS(180)', Math.PI], ['=GD(0)', 0]
  ])("evaluates original mathematical fixture %s", (formula, expected) => {
    expect(evaluate(formula)).toEqual({ kind: "number", value: expected });
  });
  it.each<[string, string]>([
    ['=SERIESSUM(0,0,2,{1,2,3})', '#NUM!'], ['=SERIESSUM(0,0,1,{1,1,0.5})', '#NUM!'],
    ['=SERIESSUM(0,2,-1,{1,2,3})', '#NUM!'], ['=SERIESSUM(0,0,1,{0,1})', '#NUM!'],
    ['=SERIESSUM(2,0,1,{1,TRUE})', '#VALUE!'],
    ['=SERIESSUM(2,0,1,{1,#N/A})', '#N/A'],
    ['=POWER(0,0)', '#NUM!'], ['=POWER(0,-1)', '#DIV/0!'], ['=SQRT(-1)', '#NUM!'],
    ['=MOD(3,0)', '#DIV/0!'], ['=QUOTIENT(3,0)', '#DIV/0!'], ['=LN(0)', '#NUM!'],
    ['=LN1P(-1)', '#NUM!'], ['=FACT(-1)', '#NUM!'], ['=COMBIN(2,3)', '#NUM!'],
    ['=MROUND(-3,2)', '#NUM!'], ['=FLOOR(2,0)', '#DIV/0!'], ['=CEILING(2,-1)', '#NUM!'],
    ['=ROUNDUP(1,-309)', '#NUM!'], ['=ROUND(1,-309)', 'zero'], ['=EXP(1000)', '#NUM!']
  ])("preserves mathematical domain/overflow %s", (formula, expected) => {
    expect(evaluate(formula)).toEqual(expected === 'zero' ? { kind: "number", value: 0 } : { kind: "error", value: expected });
  });

  // Exact Gnumeric 1.12.61 / AArch64 glibc 2.41 application observations.
  it.each<[string, number]>([
    ["=ACOS(0.47684653539842481)", 1.0737327342644212],
    ["=ACOS(-0.18961580202624795)", 1.761567161793718],
    ["=ACOS(-0.24189748519466425)", 1.8151172644569062],
    ["=ACOS(-0.99058806694854473)", 3.0042847200959666],
    ["=ACOS(-0.17515426099665632)", 1.7468587759368865],
    ["=ACOS(-0.64395899271713875)", 2.2704581424078163],
    ["=ACOS(0.34306401337314196)", 1.2206193882018537],
    ["=ACOS(0.45133428199645276)", 1.1025363153251002],
    ["=ACOS(-0.86781127009276182)", 2.6215767353142634],
    ["=ACOS(-0.29783221995591802)", 1.8732173393349238],
    ["=ACOS(0.40524757444538073)", 1.1535467045540078],
    ["=ACOS(-0.38763370140682363)", 1.9688595260439332],
    ["=ACOS(-1)", 3.141592653589793],
    ["=ACOS(-0)", 1.5707963267948966],
    ["=ACOS(0)", 1.5707963267948966],
    ["=ACOS(1)", 0],
    ["=ACOS(0.99999999999999989)", 1.4901161193847656e-08]
  ])("retains native ACOS rounding %s", (formula, expected) => {
    expect(evaluate(formula)).toEqual({ kind: "number", value: expected });
  });
  it.each(["=ACOS(1.0000000000000002)", "=ACOS(-1.0000000000000002)", "=ACOS(2)", "=ACOS(-2)"])("rejects ACOS outside its domain %s", formula => {
    expect(evaluate(formula)).toEqual({ kind: "error", value: "#NUM!" });
  });
});

describe("acot", () => {
  it.each([
    ["-1", 3 * Math.PI / 4],
    ["1", Math.PI / 4],
    ["0", Math.PI / 2],
    ["-0", Math.PI / 2],
    ["1e-300", Math.PI / 2],
    ["-1e-300", Math.PI / 2],
    ["1e300", 1e-300],
    ["-1e300", Math.PI]
  ] as const)("evaluates ACOT(%s) on Excel's principal branch", (input, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [{
      row: 0, column: 0, formula: `=ACOT(${input})`, value: { kind: "blank" }
    }] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expected });
  });
});

describe("conditional-math", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  it.each<[string, number]>([
    ['=COUNTIF(A1:A3,">2")',2], ['=SUMIF(A1:A3,">2")',8], ['=AVERAGEIF(A1:A3,">2")',4],
    ['=COUNTIFS(A1:A3,">2",A1:A3,"<5")',1], ['=SUMIFS(A1:A3,A1:A3,">2")',8],
    ['=AVERAGEIFS(A1:A3,A1:A3,">2")',4], ['=MINIFS(A1:A3,A1:A3,">2")',3], ['=MAXIFS(A1:A3,A1:A3,">2")',5]
  ])("evaluates original conditional math %s", (formula, value) => {
    const result = recalculateWorkbook({sheets:[{id:'s',name:'Sheet',cells:[
      ...[1,3,5].map((value,row)=>({row,column:0,value:{kind:'number' as const,value}})),
      {row:0,column:1,formula,formulaDirty:true,value:{kind:'number',value:0}}
    ]}]},context);
    expect(result.sheets[0]!.cells[3]!.value).toEqual({kind:'number',value});
  });
});

describe("gcd-lcm", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  function evaluate(formula: string) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, value: { kind: "boolean", value: true } },
      { row: 1, column: 0, value: { kind: "number", value: 2 } },
      { row: 2, column: 0, value: { kind: "boolean", value: false } },
      { row: 3, column: 0, value: { kind: "error", value: "#DIV/0!" } },
      { row: 0, column: 1, formula, value: { kind: "blank" } }
    ] }] }, context, true).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
  }

  it.each(["GCD", "LCM"])("rejects Boolean operands in %s regardless of their source", name => {
    for (const args of ["TRUE,2", "FALSE,2", "A1,2", "A3,2", "A1:A2", "A2:A3",
      "{4,TRUE,12}", "{4,FALSE,12}", "{4;TRUE;12}", "1=1,2", "0,FALSE"]) {
      const formula = `=${name}(${args})`;
      expect(evaluate(formula), formula).toEqual({ kind: "error", value: "#VALUE!" });
    }
  });

  it.each(["GCD", "LCM"])("preserves numeric inputs and error propagation in %s", name => {
    for (const args of ["4,8,12", "{4,8,12}", '4,"8",12']) {
      expect(evaluate(`=${name}(${args})`)).toEqual({ kind: "number", value: name === "GCD" ? 4 : 24 });
    }
    for (const args of ["A4,2", "2,A4", "{4,#DIV/0!,12}"]) {
      expect(evaluate(`=${name}(${args})`)).toEqual({ kind: "error", value: "#DIV/0!" });
    }
  });

  it.each(["GCD", "LCM"])("rejects omitted operands in %s", name => {
    for (const args of [",5", "5,", "5,,10", ",", "A5,"]) {
      expect(evaluate(`=${name}(${args})`), args).toEqual({ kind: "error", value: "#N/A" });
    }
  });

  it.each(["GCD", "LCM"])("requires numeric operands among blank references in %s", name => {
    for (const args of ["A5", "A5,A6,A7", "A5:A7"]) {
      expect(evaluate(`=${name}(${args})`), args).toEqual({ kind: "error", value: "#VALUE!" });
    }
    for (const args of ["A5,5", "5,A5", "A5:A7,5"]) {
      expect(evaluate(`=${name}(${args})`), args).toEqual({ kind: "number", value: 5 });
    }
  });

  it.each([
    ["MULTINOMIAL", "#NUM!"], ["SUMA", 0], ["SUMSQ", 0], ["HYPOT", 0], ["G_PRODUCT", 0]
  ] as const)("retains %s blank handling", (name, expected) => {
    expect(evaluate(`=${name}(A5:A7)`)).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  });

  it.each([
    ["SUMA", 5], ["SUMSQ", 16], ["HYPOT", 4], ["G_PRODUCT", 4]
  ] as const)("retains %s Boolean handling", (name, expected) => {
    for (const args of ["TRUE,4", "A1,4", "{TRUE,4}"]) {
      expect(evaluate(`=${name}(${args})`)).toEqual({ kind: "number", value: expected });
    }
  });
});

describe("gcd-lcm-text", () => {
  it.each([
    ['LCM(A1,A2)', 24], ['GCD(A1,A2)', 2],
    ['LCM(A1:A2)', 24], ['GCD(A1:A2)', 2],
    ['LCM({"8",6})', 24], ['GCD({"8",6})', 2],
    ['LCM(" 10 ",3)', 30], ['GCD(" 10 ",3)', 1],
    ['LCM(A3,3,A4)', 30], ['GCD(A3,3,A4)', 1],
    ['LCM("8.9",6)', 24], ['GCD("8.9",6)', 2],
    ['LCM("0",6)', 0], ['GCD("0",6)', 6],
    ['LCM("-8",6)', "#NUM!"], ['GCD("-8",6)', "#NUM!"],
    ['LCM("skip",6)', "#VALUE!"], ['GCD("skip",6)', "#VALUE!"],
    ['LCM("8",1/0)', "#DIV/0!"], ['GCD("8",1/0)', "#DIV/0!"],
    ['SUMSQ(A1:A2)', 36], ['MULTINOMIAL(A1:A2)', 1],
    ['HYPOT(A1:A2)', 6], ['G_PRODUCT(A1:A2)', 6], ['SUMA(A1:A2)', 6]
  ] as const)("evaluates numeric text in %s as %s", (expression, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "8" } },
      { row: 1, column: 0, value: { kind: "number", value: 6 } },
      { row: 2, column: 0, formula: '= " 10 "', value: { kind: "blank" } },
      { row: 0, column: 1, formula: `=${expression}`, value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells.at(-1)!.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  });
});

describe("gcd-zero", () => {
  it.each([
    ["GCD(0,0)", 0], ["GCD({0,0,0})", 0], ["GCD(0.00037,0.0001)", 0],
    ["GCD(0)", 0], ["GCD(A1:A3)", 0], ["GCD(0,6)", 6], ["GCD(6,0)", 6],
    ["GCD(8,12)", 4], ["GCD(8.9,12.7)", 4], ["GCD(-1,2)", "#NUM!"],
    ["GCD(0,-1)", "#NUM!"], ["GCD(0,1/0)", "#DIV/0!"], ["LCM(0,6)", 0]
  ] as const)("evaluates %s as %s", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 1, formula, value: { kind: "blank" } },
      { row: 0, column: 0, value: { kind: "number", value: 0 } },
      { row: 1, column: 0, value: { kind: "number", value: 0.00037 } },
      { row: 2, column: 0, value: { kind: "number", value: 0.0001 } }
    ] }] }, {
      own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  });
});

describe("lcm", () => {
  it.each([
    ["0,4,12", 0], ["4,0,12", 0], ["4,12,0", 0],
    ["0,0", 0], ["0", 0], ["0.5,4", 0], ["4,12", 12],
    ["{4,0,12}", 0], ["0,-4", "#NUM!"], ["-4,0", "#NUM!"],
    ["0,1/0", "#DIV/0!"]
  ] as const)("evaluates LCM(%s) as %s", (args, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=LCM(${args})`, value: { kind: "number", value: 999 } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  });
});

describe("multinomial-booleans", () => {
  it.each([
    ["MULTINOMIAL(TRUE,1,2)", "#VALUE!"], ["MULTINOMIAL(FALSE,1,2)", "#VALUE!"],
    ["MULTINOMIAL(1,2,TRUE)", "#VALUE!"], ["MULTINOMIAL(1,2,FALSE)", "#VALUE!"],
    ["MULTINOMIAL({TRUE,1,2})", "#VALUE!"], ["MULTINOMIAL({1;2;FALSE})", "#VALUE!"],
    ["MULTINOMIAL(A1,2)", "#VALUE!"], ["MULTINOMIAL(A3,2)", "#VALUE!"],
    ["MULTINOMIAL(A1:A2)", "#VALUE!"], ["MULTINOMIAL(A2:A3)", "#VALUE!"],
    ["MULTINOMIAL(1=1,2)", "#VALUE!"], ["MULTINOMIAL(A4,2)", "#VALUE!"],
    ["MULTINOMIAL(1,2,3)", 60], ["MULTINOMIAL(0,2,3)", 10],
    ["MULTINOMIAL(-1,2,3)", "#NUM!"], ["MULTINOMIAL(A5,2)", "#DIV/0!"],
    ["GCD(A1:A3)", "#VALUE!"], ["LCM(A1:A3)", "#VALUE!"], ["SUMSQ(A1:A3)", 4],
    ["SUMA(A1:A3)", 3], ["HYPOT(A1:A3)", 2], ["G_PRODUCT(A1:A3)", 2]
  ] as const)("evaluates %s as %s without changing other math functions' Boolean rules", (expression, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, value: { kind: "boolean", value: true } },
      { row: 1, column: 0, value: { kind: "number", value: 2 } },
      { row: 2, column: 0, value: { kind: "boolean", value: false } },
      { row: 3, column: 0, formula: "=FALSE()", value: { kind: "blank" } },
      { row: 4, column: 0, formula: "=1/0", value: { kind: "blank" } },
      { row: 0, column: 1, formula: `=${expression}`, value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    const value = { kind: typeof expected === "number" ? "number" : "error", value: expected };
    expect(book.sheets[0]!.cells.at(-1)).toMatchObject({ value, cachedResult: value });
  });
});

describe("numeric-current-independent", () => {
  it.each<[string, number]>([
    ["=EXP(-1.1)", 0.33287108369807955],
    ["=ILOG(0.5,4)", 0],
    ["=ILOG(0.125,4)", -1],
    ["=ILOG(0.0625,8)", -1],
    ["=ILOG(0.5,2)", -1],
    ["=ILOG(0.5,3)", -1],
    ["=ODD(9007199254740992)", 9007199254740992],
    ["=ODD(-9007199254740992)", -9007199254740992],
    ["=ODD(4503599627370497)", 4503599627370497],
    ["=ODD(0)", 1],
    ["=ODD(-2.25)", -3],
    ["=EVEN(FLT.NEXTAFTER(0,1))", 2],
    ["=EVEN(-FLT.NEXTAFTER(0,1))", -2]
  ])("preserves released scalar integer branch %s", (formula, value) => {
    const workbook = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "number", value: 0 } }
    ] }] }, {
      signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 1000, outputBytes: 1000, cells: 10, sheets: 1,
        operations: 10, workbookWork: 10000 }, own() {}
    });
    expect(workbook.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value });
  });
});

describe("reduce-pi-independent", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  function evaluate(formula: string) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [{ row: 0, column: 0, formula,
      formulaDirty: true, value: { kind: "number", value: 0 } }] }] }, context).sheets[0]!.cells[0]!.value;
  }
  it.each<[string, string | number]>([
    ["=ACOTH(2)", 0.5493061443340549],
    ["=ACOTH(-2)", -0.5493061443340549],
    ["=REDUCEPI(1,7.999999999999999)", "#VALUE!"],
    ["=REDUCEPI(1,-1.9999999999999998)", "#VALUE!"],
    ["=REDUCEPI(3.141592653589793,-1,FALSE)", -3.1415926535897936],
    ["=REDUCEPI(1.5707963267948966,0,FALSE)", -1.5707963267948968],
    ["=REDUCEPI(1.5707963267948966,0,TRUE)", 1.0],
    ["=REDUCEPI(0.7853981633974483,1,FALSE)", -0.7853981633974484],
    ["=REDUCEPI(0.7853981633974483,1,TRUE)", 1.0],
    ["=REDUCEPI(0.39269908169872414,2,FALSE)", -0.3926990816987242],
    ["=REDUCEPI(0.39269908169872414,2,TRUE)", 1.0],
    ["=REDUCEPI(0.19634954084936207,3,FALSE)", -0.1963495408493621],
    ["=REDUCEPI(0.19634954084936207,3,TRUE)", 1.0],
    ["=REDUCEPI(0.09817477042468103,4,FALSE)", -0.09817477042468105],
    ["=REDUCEPI(0.09817477042468103,4,TRUE)", 1.0],
    ["=REDUCEPI(0.04908738521234052,5,FALSE)", -0.049087385212340524],
    ["=REDUCEPI(0.04908738521234052,5,TRUE)", 1.0],
    ["=REDUCEPI(0.02454369260617026,6,FALSE)", -0.024543692606170262],
    ["=REDUCEPI(0.02454369260617026,6,TRUE)", 1.0],
    ["=REDUCEPI(0.01227184630308513,7,FALSE)", -0.012271846303085131],
    ["=REDUCEPI(0.01227184630308513,7,TRUE)", 1.0],
    ["=REDUCEPI(5e-324,-1,FALSE)", 5e-324],
    ["=REDUCEPI(5e-324,-1,TRUE)", 0.0],
    ["=REDUCEPI(1e+308,-1,FALSE)", 2.6710203145624654],
    ["=REDUCEPI(1e+308,-1,TRUE)", 0.0],
    ["=REDUCEPI(5e-324,0,FALSE)", 5e-324],
    ["=REDUCEPI(5e-324,0,TRUE)", 0.0],
    ["=REDUCEPI(10.0,0,FALSE)", 0.5752220392306203],
    ["=REDUCEPI(1e+308,0,FALSE)", -0.47057233902732803],
    ["=REDUCEPI(1e+308,0,TRUE)", 1.0],
    ["=REDUCEPI(5e-324,1,FALSE)", 5e-324],
    ["=REDUCEPI(5e-324,1,TRUE)", 0.0],
    ["=REDUCEPI(1e+308,1,FALSE)", -0.47057233902732803],
    ["=REDUCEPI(1e+308,1,TRUE)", 2.0],
    ["=REDUCEPI(5e-324,2,FALSE)", 5e-324],
    ["=REDUCEPI(5e-324,2,TRUE)", 0.0],
    ["=REDUCEPI(1e+308,2,FALSE)", 0.31482582437012024],
    ["=REDUCEPI(1e+308,2,TRUE)", 3.0],
    ["=REDUCEPI(5e-324,3,FALSE)", 5e-324],
    ["=REDUCEPI(5e-324,3,TRUE)", 0.0],
    ["=REDUCEPI(1e+308,3,FALSE)", -0.0778732573286039],
    ["=REDUCEPI(1e+308,3,TRUE)", 7.0],
    ["=REDUCEPI(5e-324,4,FALSE)", 5e-324],
    ["=REDUCEPI(5e-324,4,TRUE)", 0.0],
    ["=REDUCEPI(1e+308,4,FALSE)", -0.0778732573286039],
    ["=REDUCEPI(1e+308,4,TRUE)", 14.0],
    ["=REDUCEPI(5e-324,5,FALSE)", 5e-324],
    ["=REDUCEPI(5e-324,5,TRUE)", 0.0],
    ["=REDUCEPI(1e+308,5,FALSE)", 0.020301513096077146],
    ["=REDUCEPI(1e+308,5,TRUE)", 27.0],
    ["=REDUCEPI(5e-324,6,FALSE)", 5e-324],
    ["=REDUCEPI(5e-324,6,TRUE)", 0.0],
    ["=REDUCEPI(1e+308,6,FALSE)", 0.020301513096077146],
    ["=REDUCEPI(1e+308,6,TRUE)", 54.0],
    ["=REDUCEPI(5e-324,7,FALSE)", 5e-324],
    ["=REDUCEPI(5e-324,7,TRUE)", 0.0],
    ["=REDUCEPI(1e+308,7,FALSE)", -0.004242179510093112],
    ["=REDUCEPI(1e+308,7,TRUE)", 109.0],
   ])("matches independently chosen native reduction edge %s", (formula, value) => {
    expect(evaluate(formula)).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
  });
});

describe("roman-functions", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  it.each<[string, string | number]>([
    ['=ROMAN(999)','CMXCIX'], ['=ROMAN(999,1)','LMVLIV'], ['=ROMAN(999,2)','XMIX'],
    ['=ROMAN(999,3)','VMIV'], ['=ROMAN(999,4)','IM'], ['=ARABIC("! xix ?")',19]
  ])("evaluates original Roman fixture %s",(formula,value)=> {
    const result = recalculateWorkbook({sheets:[{id:'s',name:'Sheet',cells:[{row:0,column:0,formula,formulaDirty:true,value:{kind:'number',value:0}}]}]},context);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({kind:typeof value==='string'?'string':'number',value});
  });
});

describe("roman-independent-review", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  it.each<[string, string | number, string]>([
    ['=ARABIC("ıx")', 10, 'number'], ['=ARABIC("ﬃV")', 5, 'number'],
    ['=ARABIC("Ⅰⅰ")', 0, 'number'], ['=ARABIC("I!V")', 4, 'number'],
    ['=ARABIC("-IV")', 4, 'number'], ['=ARABIC("MIM")', 1999, 'number'],
    ['=ROMAN(-.1)', '#VALUE!', 'error'], ['=ROMAN(3999.9,4.9)', 'MMMIM', 'string'],
    ['=ROMAN(4000)', '#VALUE!', 'error'], ['=ROMAN(1,-.1)', '#VALUE!', 'error'],
    ['=ROMAN(1,5)', '#VALUE!', 'error'], ['=ARABIC(0)', 0, 'number'],
    ['=ARABIC(TRUE)', 0, 'number'], ['=ROMAN(1,TRUE)', 'I', 'string'],
  ])("Roman independent case %s", (formula, value, kind) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [{ row: 0, column: 0, formula, formulaDirty: true, value: { kind: "number", value: 0 } }] }] }, context);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
  });
});

describe("round-midpoint", () => {
  it.each([
    ["ROUND(1.05*(0.0284+0.0046)-0.0284,4)", 0.0063],
    ["ROUND(-(1.05*(0.0284+0.0046)-0.0284),4)", -0.0063],
    ["ROUND((1.05*(0.0284+0.0046)-0.0284)*10000,0)", 63],
    ["ROUND(-(1.05*(0.0284+0.0046)-0.0284)*100000,-1)", -630],
    ["ROUND(0.00624999999999,4)", 0.0062],
    ["ROUND(-0.00624999999999,4)", -0.0062],
    ["ROUND(62.4999999999999,0)", 62],
    ["ROUND(-62.4999999999999,0)", -62],
    ["ROUND(624.999999999999,-1)", 620],
    ["ROUND(-624.999999999999,-1)", -620],
    ["ROUND(0.00625000000001,4)", 0.0063],
    ["ROUND(-0.00625000000001,4)", -0.0063],
    ["ROUND(1.2345,3)", 1.235],
    ["ROUND(-1.2345,3)", -1.235],
    ["ROUND(123456789012345.4,0)", 123456789012345],
    ["ROUND(123456789012345.5,0)", 123456789012346],
    ["ROUND(1234567890123456,0)", 1234567890123456],
    ["ROUND(0,4)", 0],
    ["ROUND(1e308,2)", 1e308],
    ["ROUND(1e-300,300)", 1e-300],
    ["ROUND(1e-310,0)", 0],
    ["ROUNDUP(1.05*(0.0284+0.0046)-0.0284,4)", 0.0063],
    ["ROUNDDOWN(1.05*(0.0284+0.0046)-0.0284,4)", 0.0062],
    ["ROUNDUP(-(1.05*(0.0284+0.0046)-0.0284),4)", -0.0063],
    ["ROUNDDOWN(-(1.05*(0.0284+0.0046)-0.0284),4)", -0.0062],
    ["ROUNDUP(1.2345,3)", 1.235],
    ["ROUNDDOWN(1.2345,3)", 1.234]
  ] as const)("calculates %s as %s", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expected });
  });
});

describe("rounddown", () => {
  it.each([
    ["ROUNDDOWN(1-0.9,1)", 0.1],
    ["ROUNDDOWN(0.9-1,1)", -0.1],
    ["ROUNDDOWN((1-0.9)*10,0)", 1],
    ["ROUNDDOWN((1-0.9)*1000,-1)", 100],
    ["ROUNDDOWN((0.9-1)*1000,-1)", -100],
    ["ROUNDDOWN((1-0.9)/100,3)", 0.001],
    ["ROUNDDOWN(0.0999999999999,1)", 0],
    ["ROUNDDOWN(-0.0999999999999,1)", 0],
    ["ROUNDDOWN(0.19,1)", 0.1],
    ["ROUNDDOWN(-0.19,1)", -0.1],
    ["ROUNDDOWN(123456789012345.5,0)", 123456789012345],
    ["ROUNDDOWN(1234567890123456,0)", 1234567890123456],
    ["ROUNDDOWN(0,1)", 0],
    ["ROUNDDOWN(1e308,2)", 1e308],
    ["ROUNDDOWN(1e-300,300)", 1e-300],
    ["ROUNDDOWN(1e-310,0)", 0],
    ["ROUND(1-0.9,1)", 0.1],
    ["ROUNDUP(1-0.9,1)", 0.1],
    ["TRUNC(1-0.9,1)", 0]
  ] as const)("calculates %s as %s", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expected });
  });
});

describe("seriessum", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  function evaluate(formula: string) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 0, column: 0, value: { kind: "boolean", value: true } },
      { row: 1, column: 0, value: { kind: "boolean", value: false } },
      { row: 2, column: 0, formula: "=TRUE()", value: { kind: "blank" } },
      { row: 0, column: 1, formula, value: { kind: "blank" } }
    ] }] }, context, true).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
  }

  // Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // MATH_AND_TRIGONOMETRY/SERIESSUM.xlsx, Sheet1!F7:G7.
  it.each(["TRUE", "FALSE", "TRUE()", "FALSE()", "1=1", "1=2", "A1", "A2", "A3"])(
    "rejects logical SERIESSUM arguments from %s", operand => {
      for (const args of [`${operand},0,1`, `2,${operand},1`, `2,0,${operand}`]) {
        expect(evaluate(`=SERIESSUM(${args},{1,2,3})`)).toEqual({ kind: "error", value: "#VALUE!" });
      }
    }
  );

  it.each([
    ["=SERIESSUM(1,0,1,{1,2,3})", 6],
    ["=SERIESSUM(2,0,1,{1,2,3})", 17],
    ["=SERIESSUM(-1,0,2,{1,2,3})", 6],
    ["=SERIESSUM(0.5,1,2,{2,2,2})", 1.3125],
    ["=ABS(TRUE)", 1], ["=ABS(A1)", 1], ["=ABS(FALSE)", 0]
  ] as const)("preserves numeric calculation and shared coercion: %s", (formula, value) => {
    expect(evaluate(formula)).toEqual({ kind: "number", value });
  });

  it.each([
    ['=SERIESSUM("invalid",0,1,{1,2,3})', "#VALUE!"],
    ["=SERIESSUM(2,0,1,{1,TRUE,3})", "#VALUE!"],
    ["=SERIESSUM(NA(),0,1,{1,2,3})", "#N/A"],
    ["=SERIESSUM(2,NA(),1,{1,2,3})", "#N/A"],
    ["=SERIESSUM(2,0,NA(),{1,2,3})", "#N/A"],
    ["=SERIESSUM(2,0,1,{1,#DIV/0!,3})", "#DIV/0!"]
  ] as const)("preserves argument errors: %s", (formula, value) => {
    expect(evaluate(formula)).toEqual({ kind: "error", value });
  });
});
