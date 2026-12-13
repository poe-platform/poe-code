import { describe, expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";

describe("complex-functions", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  function evaluate(formula: string) {
    return recalculateWorkbook({sheets:[{id:'s',name:'Sheet',cells:[{row:0,column:0,formula,formulaDirty:true,value:{kind:'number',value:0}}]}]},context).sheets[0]!.cells[0]!.value;
  }
  it.each<[string, string | number]>([
    ['=COMPLEX(2,-1,"j")','2-j'], ['=COMPLEX(2,0)','2'], ['=IMREAL("2+3i")',2],
    ['=IMAGINARY("2+3i")',3], ['=IMABS("3+4i")',5], ['=IMCONJUGATE("2+3j")','2-3j'],
    ['=IMINV("i")','-i'], ['=IMNEG("2+i")','-2-i'], ['=IMDIV("1+i","1-i")','i'],
    ['=IMSUB("2+i","1+i")','1'], ['=IMSUM("2+i","3-i")','5'], ['=IMPRODUCT("i","i")','-1'],
    ['=IMSQRT("-4")','2i'], ['=IMPOWER("i",2)','-1'], ['=IMSIN(0)','0'], ['=IMCOS(0)','1'],
    ['=IMTAN(0)','0'], ['=IMSEC(0)','1'], ['=IMSINH(0)','0'], ['=IMCOSH(0)','1'], ['=IMTANH(0)','0'],
    ['=IMSECH(0)','1'], ['=IMEXP(0)','1'], ['=IMLN(1)','0'], ['=IMLOG10(1)','0'], ['=IMLOG2(1)','0'],
    ['=IMARGUMENT(1)',0], ['=IMARCSIN(0)','0'], ['=IMARCCOS(1)','0'], ['=IMARCTAN(0)','0'],
    ['=IMARCSINH(0)','0'], ['=IMARCCOSH(1)','0'], ['=IMARCTANH(0)','0']
  ])("evaluates original complex fixture %s", (formula, value) => {
    expect(evaluate(formula)).toEqual({kind:typeof value==='string'?'string':'number',value});
  });
  it.each<[string,string]>([
    ['=IMREAL("bad")','#NUM!'], ['=COMPLEX(1,1,"I")','#VALUE!'], ['=IMDIV(1,0)','#DIV/0!'],
    ['=IMPOWER(0,0)','#DIV/0!']
  ])("preserves complex errors %s", (formula,value)=>expect(evaluate(formula)).toEqual({kind:'error',value}));
});

describe("complex-empty-suffix", () => {
  it.each([
    ['=COMPLEX(3,4)', "string", "3+4i"],
    ['=COMPLEX(3,4,"")', "string", "3+4i"],
    ['=COMPLEX(3,4,IF(TRUE,"","j"))', "string", "3+4i"],
    ['=COMPLEX(3,4,A1)', "string", "3+4i"],
    ['=COMPLEX(3,4,"i")', "string", "3+4i"],
    ['=COMPLEX(3,4,"j")', "string", "3+4j"],
    ['=COMPLEX(0,-1,"")', "string", "-i"],
    ['=COMPLEX(3,0,"")', "string", "3"],
    ['=IMABS(COMPLEX(3,4,""))', "number", 5],
    ['=COMPLEX(3,4,"I")', "error", "#VALUE!"],
    ['=COMPLEX(3,4,"J")', "error", "#VALUE!"],
    ['=COMPLEX(3,4,"k")', "error", "#VALUE!"],
    ['=COMPLEX(3,4," ")', "error", "#VALUE!"],
    ['=COMPLEX(3,4,0)', "error", "#VALUE!"],
    ['=COMPLEX(3,4,FALSE)', "error", "#VALUE!"],
    ['=COMPLEX(3,4,NA())', "error", "#N/A"]
  ] as const)("handles the complex suffix in %s", (formula, kind, value) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 0, column: 0, formula: '=IF(TRUE,"","j")', value: { kind: "blank" } },
      { row: 0, column: 1, formula, value: { kind: "blank" } }
    ] }] }, {
      signal: new AbortController().signal, own() {},
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
    expect(result).toEqual({ kind, value });
  });
});

describe("complex-independent-review", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  function evaluate(formula: string) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [{ row: 0, column: 0, formula,
      formulaDirty: true, value: { kind: "number", value: 0 } }] }] }, context).sheets[0]!.cells[0]!.value;
  }
  it.each<[string, string | number | boolean]>([
    ["=IMREAL(\"2+\ufeff3i\")", "#NUM!"],
    ["=IMREAL(\"--2\")", 2.0],
    ["=IMREAL(\"2+-3i\")", 2.0],
    ["=IMREAL(\"1e-310+i\")", "#NUM!"],
    ["=IMREAL(\"1e-400+i\")", "#NUM!"],
    ["=IMREAL(TRUE)", true],
    ["=IMARCSIN(\"-2\")", "-1.5707963267948966+1.3169578969248166i"],
    ["=IMARCSIN(\"1+i\")", "0.6662394324925152+1.0612750619050357i"],
    ["=IMARCSIN(\"1e-20+i\")", "7.071067811865475E-21+0.881373587019543i"],
    ["=IMARCCOS(\"-2\")", "3.141592653589793-1.3169578969248166i"],
    ["=IMARCCOS(\"1+i\")", "0.9045568943023814-1.0612750619050357i"],
    ["=IMARCCOS(\"1e-20+i\")", "1.5707963267948966-0.881373587019543i"],
    ["=IMARCTAN(\"1+i\")", "1.0172219678978514+0.4023594781085251i"],
    ["=IMARCTAN(\"1e308+i\")", "1.1780972450961724"],
    ["=IMARCSINH(\"2\")", "1.4436354751788103"],
    ["=IMARCSINH(\"1+i\")", "1.0612750619050357+0.6662394324925152i"],
    ["=IMARCSINH(\"1e-20+i\")", "1E-10+1.5707963266948965i"],
    ["=IMARCCOSH(\"1e-20+i\")", "0.881373587019543+1.5707963267948966i"],
    ["=IMARCTANH(\"2\")", "0.5493061443340549-1.5707963267948966i"],
    ["=IMARCTANH(\"-2\")", "-0.5493061443340549+1.5707963267948966i"],
    ["=IMARCTANH(\"1+i\")", "0.4023594781085251+1.0172219678978514i"],
    ["=IMARCTANH(\"1e-20+i\")", "5E-21+0.7853981633974483i"],
    ["=IMTAN(\"1+1000i\")", "i"],
    ["=IMTAN(\"1-1000i\")", "-i"],
    ["=IMTANH(\"1000+i\")", "1"],
    ["=IMCOT(\"1+1000i\")", "-i"],
    ["=IMCOTH(\"1000+i\")", "1"],
    ["=IMDIV(\"1e308+1e308i\",\"1e308+1e308i\")", "1-1.8408708050260598E-17i"],
    ["=IMDIV(\"1e-300+1e-300i\",\"1e-300+1e-300i\")", "1+1.4239941048649493E-17i"],
    ["=IMDIV(\"1e308+1e308i\",\".9+.9i\")", "1.1111111111111112E+308-1.0933546727278559E+291i"],
    ["=IMSQRT(\"1e308+1e308i\")", "1.09868411346781E+154+4.5508986056222734E+153i"],
    ["=IMLOG2(\".5+.25j\")", "-0.8390359525563188+0.6689021062254881j"],
    ["=IMLOG10(\"1e-20+1e-20i\")", "-19.84948500216801+0.3410940884604603i"],
    ["=IMPOWER(\"j\",.5)", "0.7071067811865476+0.7071067811865476i"],
    ["=IMARGUMENT(\"-1-0i\")", 3.141592653589793],
    ["=IMSECH(\".5+.25j\")", "0.9027036939453982-0.10651712464877595j"],
    ["=IMTAN(\"-2-.25i\")", "1.5966892107707558-1.0993981352117788i"],
    ["=IMARCSIN(\"-2-.25i\")", "-1.427924144520526-1.3287633703408077i"],
    ["=IMARCSEC(\".5+.25j\")", "0.5352384153948206+1.2321615351709956j"],
    ["=IMARCCSC(\".5+.25j\")", "1.0355579114000761-1.2321615351709956j"],
    ["=IMARCSECH(\".5+.25j\")", "1.2321615351709956-0.5352384153948206j"],
    ["=IMARCCOT(\".5+.25j\")", "1.0865418364649302-0.20058661813123432j"],
    ["=IMARCCOT(\"-2-.25i\")", "-0.4586849928070674+0.049544232145937186i"],
    ["=IMARCCOTH(\".5+.25j\")", "0.500370000052531-1.25639818358718j"],
    ["=IMPOWER(\"1+i\",\".5+.5j\")", "0.6777725052404346+0.43060227011683755j"],
    ["=IMPOWER(\"1e-300+1e-300i\",\".5\")", "1.09868411346781E-150+4.5508986056222734E-151i"],
    ["=IMPOWER(\"1e-300+1e-300i\",\"-.5\")", "7.768869870150186E+149-3.217971264527913E+149i"],
    ["=IMPOWER(\"1e-300+1e-300i\",\"1+i\")", "4.121849025825564E-302+6.434750879112213E-301i"],
    ["=IMPOWER(\"1e-300+1e-300i\",\"1e308\")", "0"],
    ["=IMPOWER(\"1e-300+1e-300i\",\"1e-300\")", "1+7.853981633974484E-301i"],
    ["=IMPRODUCT(\"1e100+1e100i\",\"1e-100-1e-100i\")", "2-3.58947909123628E-17i"],
    ["=IMPOWER(\"1e308+1e308i\",\"1e-300\")", "#NUM!"],
    ["=IMPOWER(\"1e-300+i\",\"1+i\")", "0.2078795763507619i"],
    ["=IMPOWER(\"1e-300+i\",\"1e308\")", "1"],
    ["=IMPOWER(\"1+1e-300i\",\"1e308\")", "-0.36338509271314534+0.9316390258001533i"],
    ["=IMPOWER(\"j\",3)", "-i"],
   ])("matches independently selected complex edge %s", (formula, value) => {
    expect(evaluate(formula)).toEqual({ kind: typeof value === "boolean" ? "boolean" : typeof value === "number" ? "number" : value.startsWith("#") ? "error" : "string", value });
  });
});

describe("complex-scientific-independent", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  function calculate(formula: string) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "number", value: 0 } }
    ] }] }, context).sheets[0]!.cells[0]!.value;
  }
  it.each<[string, number]>([
    ['=IMREAL(IMIGAMMA("1+i","50+i",FALSE,TRUE))', -3.6102258005726786e-22],
    ['=IMAGINARY(IMIGAMMA("1+i","50+i",FALSE,TRUE))', -3.326553293976447e-23],
    ['=IMREAL(IMIGAMMA(0.5,-50,TRUE,TRUE))', 0],
    ['=IGAMMA(1,1e-20)', 1e-20],
  ])("repairs original incomplete gamma boundary %s", (formula, expected) => {
    const actual = calculate(formula);
    expect(actual.kind).toBe("number");
    if (actual.kind === "number") {
      if (expected === 0) expect(actual.value).toBe(0);
      else expect(Math.abs(actual.value - expected)).toBeLessThanOrEqual(Math.abs(expected) * 32 * Number.EPSILON);
    }
  });
  it("formats incomplete gamma using its second complex argument's unit", () => {
    const actual = calculate('=IMIGAMMA("1+i","50+j",FALSE,TRUE)');
    expect(actual.kind).toBe("string");
    if (actual.kind === "string") expect(actual.value.endsWith("j")).toBe(true);
  });
  it("uses the released factorial multiplication path", () => {
    expect(calculate('=IMAGINARY(IMFACT("1+i"))')).toEqual({ kind: "number", value: .3430658398165455 });
  });
  it.each<[string, string]>([
    ['=IMIGAMMA("1+i","50+i",FALSE,TRUE)', '-3.6102258005726786E-22-3.326553293976447E-23i'],
    ['=IMIGAMMA("1+i","50+i",TRUE,TRUE)', '1+3.326553293976447E-23i'],
    ['=IMFACT("1+i")', '0.6529654964201668+0.3430658398165455i'],
    ['=IMGAMMA("-1+i")', '-0.17153291990827269+0.3264827482100833i'],
    ['=IMIGAMMA("1+i","50+i",TRUE,FALSE)', '1-3.9373630180640355E-23i'],
  ])("retains the released complex field %s", (formula, expected) => {
    expect(calculate(formula)).toEqual({ kind: "string", value: expected });
  });
  it("avoids cancellation in the positive incomplete gamma prefactor", () => {
    const actual = calculate('=IGAMMA(1000,1000)');
    expect(actual.kind).toBe("number");
    if (actual.kind === "number") expect(Math.abs(actual.value - .5042052441802155)).toBeLessThanOrEqual(2 * Number.EPSILON);
  });
  it("retains the native rounded positive gamma result near its mean", () => {
    expect(calculate('=IGAMMA(1000,1000)')).toEqual({ kind: "number", value: .5042052441802155 });
  });
  it.each(['=IMGAMMA(0)', '=IMFACT(-1)', '=IGAMMA(-1,1,TRUE,FALSE)', '=IMIGAMMA("1+i",0)'])(
    "preserves source pole/failure %s", formula => {
      expect(calculate(formula)).toEqual({ kind: "error", value: "#NUM!" });
    }
  );
  it.each<[string, number]>([
    ['=IGAMMA(0,0)', 1],
    ['=IGAMMA(2,0,TRUE,FALSE)', 0],
    ['=IGAMMA(2,0,FALSE,FALSE)', 1],
    ['=IGAMMA(1000,1000,FALSE,TRUE)', .4957947558197845],
    ['=IMREAL(IMIGAMMA("1+i","50+i",TRUE,FALSE))', 1],
  ])("preserves released flag and degenerate behavior %s", (formula, expected) => {
    expect(calculate(formula)).toEqual({ kind: "number", value: expected });
  });
});

describe("complex-scientific", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  it.each<[string,string | number]>([
    ['=IMGAMMA(6)','120'], ['=IMFACT(5)','120'], ['=IMIGAMMA(1,1)','0.6321205588285577'],
    ['=IMIGAMMA(-1,1)','1'], ['=IMREAL(IMGAMMA("1+i"))',.498015668118356],
    ['=IMAGINARY(IMGAMMA("1+i"))',-Number("0.15494982830181068")]
  ])("evaluates original complex scientific fixture %s",(formula,value)=> {
    const result = recalculateWorkbook({sheets:[{id:'s',name:'Sheet',cells:[{row:0,column:0,formula,formulaDirty:true,value:{kind:'number',value:0}}]}]},context).sheets[0]!.cells[0]!.value;
    if(typeof value==='string') expect(result).toEqual({ kind: 'string', value });
    else {
      expect(result.kind).toBe('number');
      if(result.kind==='number') expect(result.value).toBeCloseTo(value,14);
    }
  });
});
