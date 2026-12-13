import { describe, expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext, Diagnostic } from "../contracts.js";

describe("scientific-functions", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  it.each<[string, number]>([
    ['=GAMMA(6)',120], ['=GAMMALN(1)',0], ['=POCHHAMMER(3,4)',360], ['=LAMBERTW(0)',0],
    ['=DIGAMMA(1)',-.5772156649015329], ['=GAMMA(.5)',Math.sqrt(Math.PI)], ['=BETA(2,3)',1/12],
    ['=BETALN(1,1)',0]
  ])("evaluates original scientific fixture %s",(formula,value)=> {
    const result = recalculateWorkbook({sheets:[{id:'s',name:'Sheet',cells:[{row:0,column:0,formula,formulaDirty:true,value:{kind:'number',value:0}}]}]},context);
    expect(result.sheets[0]!.cells[0]!.value.kind).toBe('number');
    if(result.sheets[0]!.cells[0]!.value.kind==='number') expect(result.sheets[0]!.cells[0]!.value.value).toBeCloseTo(value,14);
  });
});

describe("scientific-independent-review", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  it.each<[string, number]>([
    ["=GAMMA(1.5)", .886226925452758],
    ["=GAMMA(2.5)", 1.329340388179137],
    ["=GAMMA(-171.5)", 1.9316265431712e-310],
    ["=GAMMA(-172.5)", -1.11978350329e-312],
    ["=POCHHAMMER(1e20,.5)", 1e10],
    ["=POCHHAMMER(-3,.5)", 0],
    ["=DIGAMMA(-.5)", .03648997397857653],
    ["=LAMBERTW(1e-300)", 1e-300],
  ])("independent numerical regression %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [{ row: 0, column: 0, formula, formulaDirty: true, value: { kind: "number", value: 0 } }] }] }, context);
    const value = result.sheets[0]!.cells[0]!.value;
    expect(value.kind).toBe("number");
    if (expected !== 0 && value.kind === "number") expect(Math.abs((value.value - expected) / expected)).toBeLessThan(2e-11);
    if (expected === 0 && value.kind === "number") expect(value.value).toBe(0);
  });
  it.each(["=BETA(1,1e300)", "=LAMBERTW(1e300)", "=LAMBERTW(-1e-300,-1)"])("preserves native intermediate overflow %s", formula => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [{ row: 0, column: 0, formula, formulaDirty: true, value: { kind: "number", value: 0 } }] }] }, context);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#NUM!" });
  });
  it.each<[string, number]>([
    ['=LAMBERTW(-0.3678794411714423)', -.9999999845821744],
    ['=LAMBERTW(-0.3678794411714423,-1)', -1.0000000122398298],
  ])("preserves pinned native fused branchpoint evaluation %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [{ row: 0, column: 0, formula, formulaDirty: true, value: { kind: "number", value: 0 } }] }] }, context);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expected });
  });
});

describe("bessel-large-arguments", () => {
  // Unmodified Gnumeric 1.12.61 phase functions with goffice 0.10.62,
  // clang -O2 -ffp-contract=fast on arm64 Darwin. These are source-profile
  // results, including its documented loss of accuracy above 2^52.
  it.each([
    [4503599627370496, 0, 3.267684296787875e-9, 1.1431545178992597e-8, 0],
    [4503599627370497, 0, -7.8537762192392634e-9, 8.9261517431049082e-9, 1],
    [4503599627370497, 12, -7.8537762192394056e-9, 8.9261517431047824e-9, 1],
    [1e20, 12, 6.6980090407034232e-12, -7.9506819824254498e-11, 1],
    [1e20, 1e18, 4.0491827940740997e-11, 6.8752657602849486e-11, 2],
    [1e150, 0, 6.7760206620041392e-76, -4.2127806998289311e-76, 2],
    [1e150, .5, 1.812484359062439e-76, -7.7702559600641314e-76, 2],
    [1e155, 0, NaN, NaN, 1],
    [1e300, 1e298, NaN, NaN, 1]
  ])("preserves phase results and warnings at x=%s, order=%s", (x, order, j, y, warnings) => {
    for (const [name, value] of [["BESSELJ", j], ["BESSELY", y]] as const) {
      const diagnostics: Diagnostic[] = [];
      const result = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
        { row: 0, column: 0, value: { kind: "blank" }, formula: `=${name}(${x},${order})` }
      ] }] }, { signal: new AbortController().signal, own() {},
        environment: { env: {}, locale: "C", timezone: "UTC" },
        limits: { inputBytes: 10000, outputBytes: 10000, cells: 1, sheets: 1, operations: 10000 } }, true,
      diagnostic => diagnostics.push(diagnostic));
      expect(result.sheets[0]!.cells[0]!.value).toEqual(Number.isNaN(value)
        ? { kind: "error", value: "#NUM!" } : { kind: "number", value });
      expect(diagnostics).toHaveLength(warnings!);
      for (const diagnostic of diagnostics) expect(diagnostic).toMatchObject({
        code: "numeric-warning", severity: "warning", message: "Reduced accuracy for very large trigonometric arguments"
      });
    }
  });
});

describe("bessel-phase-boundary", () => {
  // Unchanged Gnumeric 1.12.61 sf-bessel.c phase functions, compiled with
  // goffice 0.10.62 on arm64. Source binding and scope: gap-resolution.json,
  // reference.besselPhaseBoundary. The source warns only above 1 / DBL_EPSILON.
  it.each<[string, number]>([
    ["=BESSELJ(1000000000001,0)", 7.208567448810501e-7],
    ["=BESSELY(1000000000001,0)", -3.420311765416154e-7],
    ["=BESSELJ(10000000000000,0)", 1.1926484739665656e-7],
    ["=BESSELY(10000000000000,0)", -2.2234629165383081e-7],
    ["=BESSELJ(10000000000000,0.5)", -7.288958824874797e-8],
    ["=BESSELY(10000000000000,0.5)", -2.415555529514611e-7],
    ["=BESSELJ(10000000000000,10)", -1.192648473977683e-7],
    ["=BESSELY(10000000000000,10)", 2.2234629165323445e-7],
    ["=BESSELJ(100000000000000,1)", 4.335345487723155e-8],
    ["=BESSELY(100000000000000,1)", 6.698265203680475e-8],
    ["=BESSELJ(100000000000000,23.5)", -7.801940940859291e-8],
    ["=BESSELY(100000000000000,23.5)", -1.6708365545743153e-8],
    ["=BESSELJ(1000000000000000,4)", 6.156638646884826e-9],
    ["=BESSELY(1000000000000000,4)", 2.4468665123771374e-8],
    ["=BESSELJ(4503599627370496,12)", 3.2676842967876922e-9],
    ["=BESSELY(4503599627370496,12)", 1.143154517899265e-8],
    ["=BESSELJ(10000000000000,-1.5)", 7.288958824872383e-8],
    ["=BESSELY(10000000000000,-1.5)", 2.415555529514684e-7],
    ["=BESSELJ(10000000000000,100000000000)", -2.4447238162966473e-7],
    ["=BESSELY(10000000000000,100000000000)", -6.243729009727955e-8],
  ])("keeps source phase dispatch through the precise argument boundary: %s", (formula, value) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
      { row: 0, column: 0, value: { kind: "blank" }, formula }
    ] }] }, { signal: new AbortController().signal, own() {},
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 1, sheets: 1, operations: 10000 } }, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value });
  });
});

describe("gamma-current-independent", () => {
  it.each<[string, number | string]>([
    ["=GAMMA(0.125)", 7.533941598797612],
    ["=GAMMA(1.25)", .906402477055477],
    ["=GAMMA(10.25)", 639232.5987795768],
    ["=GAMMA(1e-300)", 9.999999999999999e299],
    ["=GAMMA(1e-308)", 1e308],
    ["=GAMMA(30)", 8.841761993739702e30],
    ["=GAMMA(33.97597403731027)", 7.980835739613098e36],
    ["=GAMMA(30.5)", 4.822696933490909e31],
    ["=GAMMA(170.5)", 5.56209241456e305],
    ["=GAMMA(-0.125)", -8.717218859383175],
    ["=GAMMA(-10.25)", -6.780818043294673e-7],
    ["=GAMMA(-169.5)", 5.6482208842233253e-306],
    ["=GAMMA(-3.0565437956300383)", 2.758723486669502],
    ["=GAMMA(-170.25)", -1.6938387496514192e-307],
    ["=GAMMA(-170.5)", -3.3127395215386074e-308],
    ["=HEXREP(GAMMA(-171.25))", "0x0.0b613eac8c702p-1022"],
    ["=HEXREP(GAMMA(-171.5))", "0x0.0238ee05c879ep-1022"],
    ["=HEXREP(GAMMA(-173.25))", "0x0.000018fdb557fp-1022"],
    ["=HEXREP(GAMMA(-174.5))", "-0x0.0000000723a81p-1022"],
    ["=HEXREP(GAMMA(-177.5))", "0x0.0000000000001p-1022"]
  ])("rounds the independently referenced gamma value %s", (formula, value) => {
    const workbook = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "number", value: 0 } }
    ] }] }, {
      signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 1000, outputBytes: 1000, cells: 10, sheets: 1,
        operations: 10, workbookWork: 10000 }, own() {}
    });
    expect(workbook.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof value === "number" ? "number" : "string", value });
  });
});

describe("special-numeric", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  it.each<[string,number]>([
    ['=BESSELJ(0,0)',1], ['=BESSELI(0,1)',0], ['=BESSELJ(1,0)',.7651976865579666],
    ['=BESSELI(1,0)',1.2660658777520084], ['=BESSELK(1,0)',.4210244382407083],
    ['=BESSELY(1,0)',.08825696421567696], ['=ERF(0)',0], ['=ERFC(0)',1],
    ['=ERF(1)',.8427007929497149], ['=ERFC(1)',.15729920705028513],
    ['=IGAMMA(1,1)',.6321205588285577], ['=REDUCEPI(0,1)',0]
  ])("evaluates original special numeric fixture %s",(formula,value)=> {
    const result = recalculateWorkbook({sheets:[{id:'s',name:'Sheet',cells:[{row:0,column:0,formula,formulaDirty:true,value:{kind:'number',value:0}}]}]},context).sheets[0]!.cells[0]!.value;
    expect(result.kind).toBe('number');
    if(result.kind==='number') expect(result.value).toBeCloseTo(value,14);
  });
});

describe("special-numeric-independent", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  it.each<[string, number | string]>([
    ['=BESSELJ(1,-1)', -.4400505857449335], ['=BESSELJ(1,-.5)', .4310988680183761],
    ['=BESSELY(1,-1)', .7812128213002887], ['=BESSELY(1,-.5)', .6713967071418031],
    ['=BESSELY(-1,1)', .7812128213002887], ['=BESSELY(-1,0)', .08825696421567698],
    ['=BESSELI(1,-1)', .565159103992485], ['=BESSELI(1,-.5)', 1.2312002145929675],
    ['=BESSELI(0,-1)', 0], ['=BESSELK(1,-1)', .6019072301972346],
    ['=BESSELK(1,-.5)', .4610685044478946], ['=BESSELI(710,0)', '#NUM!'],
    ['=BESSELK(710,0)', 0], ['=ERF(1,1.0000000000000002)', 6.517571512431702e-17],
    ['=BESSELJ(1000,0)', .024786686152420172], ['=BESSELJ(1e8,0)', 3.206029534041208e-5],
    ['=BESSELY(1000,0)', .0047159179776228135], ['=BESSELY(1e8,0)', 7.306391165521707e-5],
    ['=BESSELJ(12,0)', .047689310796833605], ['=BESSELJ(12.000000000000002,0)', .04768931079683398],
    ['=BESSELY(1,100)', -3.775287810110526e185], ['=BESSELK(1,100)', 5.900333183638617e185],
    ['=BESSELJ(10,100)', 6.597316064155384e-89],
    ['=BESSELY(10,2)', -.005868082442208625],
  ])("special numerical independent regression %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [{ row: 0, column: 0, formula, formulaDirty: true, value: { kind: "number", value: 0 } }] }] }, context).sheets[0]!.cells[0]!.value;
    if (typeof expected === "string") expect(result).toEqual({ kind: "error", value: expected });
    else {
      expect(result.kind).toBe("number");
      if (result.kind === "number") {
        if (expected === 0) expect(result.value).toBe(0);
        else expect(Math.abs((result.value - expected) / expected)).toBeLessThan(2e-14);
      }
    }
  });
  it.each<[string, number]>([
    ['=BESSELJ(2,-.5)', -.23478571040624846],
    ['=BESSELJ(5,-.5)', .1012177091851084],
    ['=BESSELJ(10,-.5)', -.21170886633139815],
    ['=BESSELY(2,.5)', .23478571040624846],
    ['=BESSELY(5,.5)', -.1012177091851084],
    ['=BESSELY(10,.5)', .21170886633139815],
    ['=BESSELI(10,0)', 2815.7166284662553],
    ['=BESSELI(700,0)', 1.5295933476718735e302],
    ['=BESSELY(1000,0)', .0047159179776228135],
    ['=BESSELJ(10,0)', -.2459357644513484],
    ['=BESSELY(10,0)', .055671167283599304],
    ['=BESSELY(11.180339887498949,0)', -.19524864120782978],
    ['=BESSELJ(12,0)', .047689310796833605],
    ['=BESSELJ(12.000000000000002,0)', .04768931079683398],
    ['=BESSELK(.1,0)', 2.427069024702017],
    ['=BESSELK(1,.5)', .4610685044478946],
    ['=BESSELK(2,0)', .11389387274953346],
    ['=BESSELK(5,0)', .0036910983340425942],
    ['=BESSELK(10,0)', 1.7780062316167654e-5],
    ['=BESSELK(1,100)', 5.900333183638617e185],
    ['=BESSELK(2,100)', 4.61941597760128e155],
    ['=ERF(8,8.0001)', 1.8082597972131393e-32],
    ['=ERF(-8,-8.0001)', -1.8082597972131393e-32],
  ])("preserves released numeric recurrence and tail operations %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [{ row: 0, column: 0, formula, formulaDirty: true, value: { kind: "number", value: 0 } }] }] }, context).sheets[0]!.cells[0]!.value;
    expect(result).toEqual({ kind: "number", value: expected });
  });
  it.each<[string, number]>([
    ['=BESSELJ(1,2)', .11490348493190049],
    ['=BESSELJ(1,5)', .0002497577302112345],
    ['=BESSELJ(1,100)', 8.431828789626699e-189],
    ['=BESSELJ(2,2)', .3528340286156376],
    ['=BESSELY(1,0)', .08825696421567698],
    ['=BESSELJ(1,-1)', -.4400505857449335],
    ['=BESSELJ(-1,1)', -.4400505857449335],
    ['=BESSELI(-1,0)', 1.2660658777520084],
    ['=BESSELI(1,100)', 8.47367400813808e-189],
    ['=BESSELY(1,-.5)', .6713967071418031],
    ['=BESSELI(1,-.5)', 1.2312002145929675],
  ])("preserves native quad series rounding %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [{ row: 0, column: 0, formula, formulaDirty: true, value: { kind: "number", value: 0 } }] }] }, context).sheets[0]!.cells[0]!.value;
    expect(result).toEqual({ kind: "number", value: expected });
  });
  it.each<[string, number]>([
    ['=ERF(1.4999999999999998)', .9661051464753106],
    ['=ERFC(1.5)', .033894853524689274],
  ])("preserves captured scalar error-function arithmetic %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [{ row: 0, column: 0, formula, formulaDirty: true, value: { kind: "number", value: 0 } }] }] }, context).sheets[0]!.cells[0]!.value;
    expect(result).toEqual({ kind: "number", value: expected });
  });
});

describe("erf-blank-bound", () => {
  it.each([
    ["=ERF(0.5,A1)", -0.5204998778130465],
    ["=ERF(0.5,A2)", -0.5204998778130465],
    ["=ERF(0.5,A1:A1)", -0.5204998778130465],
    ["=ERF(0.5,IF(TRUE,A1,1))", -0.5204998778130465],
    ["=ERF(0.5,0)", -0.5204998778130465],
    ["=ERF(0.5)", 0.5204998778130465],
    ["=ERF(0.5,)", 0.5204998778130465],
    ["=ERF(7,A1)", -1],
    ["=ERF(0.5,NA())", "#N/A"],
    ['=ERF(0.5,"")', "#VALUE!"]
  ] as const)("distinguishes supplied blank ERF endpoints in %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 1, column: 0, value: { kind: "blank" } },
      { row: 0, column: 1, formula, value: { kind: "blank" } }
    ] }] }, {
      signal: new AbortController().signal, own() {},
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
    if (typeof expected === "number") {
      expect(result.kind).toBe("number");
      if (result.kind === "number") expect(result.value).toBeCloseTo(expected, 14);
    } else expect(result).toEqual({ kind: "error", value: expected });
  });
});

describe("erf-blank-endpoint", () => {
  it.each([
    ["ERF(0.5,B1)", -0.5204998778130465],
    ["ERF(0.5,0)", -0.5204998778130465],
    ["ERF(0.5)", 0.5204998778130465],
    ["ERF(0.5,)", 0.5204998778130465],
    ['ERF(0.5,"0")', -0.5204998778130465],
    ['ERF(0.5,"bad")', "#VALUE!"],
    ["ERF(0.5,1/0)", "#DIV/0!"],
    ["ROUND(1.25,B1)", 1],
    ["TRUNC(1.25,B1)", 1]
  ] as const)("preserves supplied and omitted arguments in %s", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [{
      row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" }
    }] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
      ? { kind: "number", value: expect.closeTo(expected, 12) }
      : { kind: "error", value: expected });
  });
});
