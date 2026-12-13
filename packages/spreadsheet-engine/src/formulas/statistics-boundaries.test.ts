import { describe, expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";

describe("statistics-boundaries", () => {
  const context:CapabilityContext={signal:new AbortController().signal,environment:{env:{},locale:'C',timezone:'UTC'},limits:{inputBytes:100000,outputBytes:100000,cells:1000,sheets:2,operations:100000,workbookWork:100000},own(){}};
  function run(formula:string){return recalculateWorkbook({sheets:[{id:'s',name:'Sheet',cells:[{row:0,column:0,value:{kind:'number',value:0},formula,formulaDirty:true}]}]},context).sheets[0]!.cells[0]!.value;}
  it('matches the captured contracted inverse-normal log-tail polynomial',()=>expect(run('=R.QNORM(-1000,0,1,TRUE,TRUE)')).toEqual({kind:'number',value:Number('-44.615747731966614')}));
  it.each(['BINOM(0,8,.3)','GEOM(0,.3)','HYPER(0,7,5,4)','NBINOM(0,3,.4)','POIS(0,3)'])('preserves upper-log discrete lower endpoints %s',arguments_=>expect(run('=R.Q'+arguments_.slice(0,-1)+',FALSE,TRUE)')).toEqual({kind:'number',value:0}));
  it.each(['=R.QCAUCHY(1,1,2)','=R.QCAUCHY(0,1,2,FALSE,TRUE)','=R.QNBINOM(-1000,3,.4,TRUE,TRUE)','=R.QNBINOM(-1000,3,.4,FALSE,TRUE)','=R.PLNORM(0,.5,.7,FALSE,TRUE)'])('preserves released tail error %s',formula=>expect(run(formula)).toEqual({kind:'error',value:'#NUM!'}));
  it.each(['=R.PNORM(-38,0,1)','=R.PLNORM(0,.5,.7,FALSE)','=R.PHYPER(1000000,7,5,4,TRUE,TRUE)','=R.PHYPER(-1,7,5,4,FALSE,TRUE)'])('preserves released exact zero tail %s',formula=>expect(run(formula)).toEqual({kind:'number',value:0}));
  it('keeps the large Cauchy log lower tail stable',()=>{
   const result=run('=R.PCAUCHY(1000000,1,2,TRUE,TRUE)');expect(result.kind).toBe('number');if(result.kind==='number')expect(Math.abs(result.value-Number('-6.3662061163e-7'))).toBeLessThan(1e-20);
  });
  it('uses the released Student-t inverse expansion after probability underflow',()=>{
   const actual=run('=R.QT(-1000,5,TRUE,TRUE)');expect(actual.kind).toBe('number');if(actual.kind==='number')expect(Math.abs(actual.value/Number('-1.1333163510624135e87')-1)).toBeLessThan(2e-13);
  });
  it.each([
   ['=OFFTRAF(0,30)',0], ['=R.PEXP(2,0)',1], ['=R.QEXP(0.3,0)',0], ['=R.QCAUCHY(0.3,1,0)',1],
   ['=R.QGAMMA(0.3,2,-1)',-1.0973492107034915], ['=R.QGAMMA(0.3,2,0)',0],
   ['=EXPPOWDIST(2,-1,1.5)',-.03273666837339508], ['=SNORM.DIST.RANGE(1000000,9)',-1.1285884059538408e-19],
   ['=SNORM.DIST.RANGE(8,-1)',-.8413447460685423], ['=SNORM.DIST.RANGE(8,0)',-.4999999999999994]
  ] as [string,number][] )('preserves released boundary %s',(formula,expected)=>{
   const actual=run(formula);expect(actual.kind).toBe('number');if(actual.kind==='number')expect(Math.abs(actual.value-expected)).toBeLessThanOrEqual(Math.max(Number.MIN_VALUE,Math.abs(expected)*2e-13));
  });
  it.each(['=R.DLNORM(2,0.5,0)','=R.PLNORM(2,0.5,0)','=R.QCHISQ(0.3,0)','=R.QGAMMA(0.3,0,3)',
   '=BETADIST(.3,-1,3)','=BETADIST(.3,0,3)','=BETADIST(.3,2,-1)','=BETADIST(.3,2,0)',
   '=BETA.DIST(.3,0,3,FALSE)','=BETA.DIST(.3,2,0,FALSE)','=BETAINV(.3,0,3)','=BETAINV(.3,2,0)',
   '=GAMMAINV(.3,2,-1)','=GAMMAINV(.3,2,0)'])('preserves released boundary error %s',formula=>expect(run(formula)).toEqual({kind:'error',value:'#NUM!'}));

  it.each([1, 1.9])('truncates legacy inverse-t degrees of freedom %s', df => {
   const actual=run(`=TINV(0.05,${df})`);
   expect(actual.kind).toBe('number');
   if(actual.kind==='number')expect(actual.value).toBeCloseTo(12.7062047361747,8);
  });
  it.each([0.9, 0, -1.9])('rejects invalid legacy inverse-t degrees of freedom %s', df => {
   expect(run(`=TINV(0.05,${df})`)).toEqual({kind:'error',value:'#NUM!'});
  });
  it('preserves fractional degrees of freedom in native R quantiles',()=> {
   const actual=run('=R.QT(0.975,1.9)');
   expect(actual.kind).toBe('number');
   if(actual.kind==='number')expect(actual.value).toBeCloseTo(4.527118077100317,10);
  });
});

describe("statistics-random", () => {
  const formulas = [
   '=RAND()', '=RANDBERNOULLI(0.4)', '=RANDBETA(2,3)', '=RANDBETWEEN(2,8)', '=RANDBINOM(0.4,8)',
   '=RANDCAUCHY(2)', '=RANDCHISQ(4)', '=RANDDISCRETE({2;4;8},{0.2;0.3;0.5})', '=RANDEXP(2)',
   '=RANDEXPPOW(2,3)', '=RANDFDIST(4,6)', '=RANDGAMMA(2,3)', '=RANDNORM(2,3)', '=RANDNORMTAIL(2,3)',
   '=RANDGEOM(0.4)', '=RANDGUMBEL(2,3)', '=RANDHYPERG(4,6,3)', '=RANDLANDAU()', '=RANDLAPLACE(2)',
   '=RANDLEVY(2,1.5,0.3)', '=RANDLOG(0.4)', '=RANDLOGISTIC(2)', '=RANDLOGNORM(2,3)', '=RANDNEGBINOM(0.4,3)',
   '=RANDPARETO(3,2)', '=RANDPOISSON(3)', '=RANDRAYLEIGH(2)', '=RANDRAYLEIGHTAIL(2,3)', '=RANDSNORM(2,3,4)',
   '=RANDSTDIST(4,2)', '=RANDTDIST(4)', '=RANDUNIFORM(2,8)', '=RANDWEIBULL(2,3)', '=SIMTABLE(2,4,8)'
  ];
  function context(seed: number): CapabilityContext {
   return { signal:new AbortController().signal, environment:{env:{},locale:'C',timezone:'UTC'},
   limits:{inputBytes:100000,outputBytes:100000,cells:1000,sheets:2,operations:100000,workbookWork:100000}, own(){},
   random:{next(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}} };
  }
  function run(formula: string, supplied: CapabilityContext) {
   return recalculateWorkbook({sheets:[{id:'s',name:'Sheet',cells:[{row:0,column:0,value:{kind:'number',value:0},formula,formulaDirty:true}]}]},supplied).sheets[0]!.cells[0]!.value;
  }
  it.each(formulas)('replays an injected stream independently for %s', formula => {
   const a=context(17), b=context(17), unrelated=context(91);
   const first=run(formula,a);
   expect(first.kind).toBe('number');
   if(first.kind==='number')expect(Number.isFinite(first.value)).toBe(true);
   run('=RANDNORM(0,1)',unrelated);
   expect(run(formula,b)).toEqual(first);
   expect(run(formula,b)).toEqual(run(formula,a));
  });
  it('bounds an adversarial rejection stream instead of hanging',()=> {
   const supplied={...context(17),random:{next:()=>.5},limits:{...context(17).limits,workbookWork:50}};
   expect(()=>run('=RANDNORM(0,1)',supplied)).toThrow('work limit');
  });
  it('observes cancellation triggered inside the random capability',()=> {
   const abort=new AbortController();
   const supplied={...context(17),signal:abort.signal,random:{next(){abort.abort(new Error('random cancelled'));return .5;}}};
   expect(()=>run('=RANDNORM(0,1)',supplied)).toThrow('random cancelled');
  });
  it('requires explicit randomness and rejects invalid capability values',()=> {
   const {random:ignoredRandom,...supplied}=context(17);
   expect(()=>run('=RAND()',supplied)).toThrow('explicit random source');
   for(const value of [-1,1,NaN,Infinity])expect(()=>run('=RAND()',{...supplied,random:{next:()=>value}})).toThrow('Invalid ssconvert random result');
  });
});

describe("statistics-stress-review", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal,
    environment: { env: {}, locale: 'C', timezone: 'UTC' },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 10000, sheets: 2, operations: 10000, workbookWork: 1000000 },
    own() {},
  };
  function calculate(formula: string, supplied = context) {
    return recalculateWorkbook({ sheets: [{ id: 's', name: 'Sheet', cells: [{ row: 0, column: 0, value: { kind: 'number', value: 0 }, formula, formulaDirty: true }] }] }, supplied).sheets[0]!.cells[0]!.value;
  }

  it.each([0, 1, 2, 3, 4, 5])('rejects duplicate interpolation knots before constructing a result array, method %s', method => {
    expect(calculate(`=ROWS(INTERPOLATION({2;1;2},{20;10;21},{1;2;3},${method}))`)).toEqual({ kind: 'error', value: '#VALUE!' });
  });

  it('keeps unsorted distinct interpolation knots valid', () => {
    expect(calculate('=INDEX(INTERPOLATION({3;1;2},{30;10;20},{1.5;2.5}),2,1)')).toEqual({ kind: 'number', value: 25 });
  });

  it('preserves single-knot staircase interpolation and averaging', () => {
    expect(calculate('=INDEX(INTERPOLATION({2},{7},{-1;2;5},2),3,1)')).toEqual({ kind: 'number', value: 7 });
    expect(calculate('=INDEX(INTERPOLATION({2},{7},{-1;2;5},3),2,1)')).toEqual({ kind: 'number', value: 7 });
  });

  it('preserves released negative-traffic DIMCIRC behavior separately from PROBBLOCK', () => {
    expect(calculate('=DIMCIRC(-1,0.1)')).toEqual({ kind: 'number', value: 1 });
    expect(calculate('=PROBBLOCK(-1,1)')).toEqual({ kind: 'error', value: '#VALUE!' });
  });

  it('uses the analytic one-circuit Erlang blocking limit', () => {
    expect(calculate('=PROBBLOCK(3,1)')).toEqual({ kind: 'number', value: .75 });
    const capacity = calculate('=OFFCAP(1,0.75)');
    expect(capacity.kind).toBe('number');
    if (capacity.kind === 'number') expect(Math.abs(capacity.value - 3)).toBeLessThan(2e-15);
  });

  it.each([
    ['=RANDCAUCHY(1)', 0],
    ['=RANDNORM(0,1)', 0],
    ['=RANDGAMMA(2,1)', .5],
    ['=RANDLOG(0.9999999)', .9999999999999999],
  ])('bounds independent random rejection/search paths: %s', (formula, draw) => {
    expect(() => calculate(String(formula), { ...context, limits: { ...context.limits, workbookWork: 50 }, random: { next: () => Number(draw) } })).toThrow('ssconvert workbook work limit exceeded');
  });

  it('rejects invalid random domains without consuming capability authority', () => {
    let draws = 0;
    const supplied = { ...context, random: { next() { draws++; throw new Error('must not draw'); } } };
    expect(calculate('=RANDGAMMA(-1,1)', supplied)).toEqual({ kind: 'error', value: '#NUM!' });
    expect(calculate('=RANDUNIFORM(2,1)', supplied)).toEqual({ kind: 'error', value: '#NUM!' });
    expect(calculate('=RANDDISCRETE({1;2},{0.3;0.3})', supplied)).toEqual({ kind: 'error', value: '#NUM!' });
    expect(draws).toBe(0);
  });
});

describe("binomial-precision", () => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }
  };
  function calculate(formula: string) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
      { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "blank" } }
    ] }] }, context).sheets[0]!.cells[0]!.value;
  }

  it.each([
    ["=R.DBINOM(2,4,0.5)", 0.375],
    ["=R.PBINOM(2,4,0.5)", 0.6875],
    ["=R.PBINOM(2,4,0.5,FALSE)", 0.3125],
    ["=BINOM.DIST.RANGE(4,0.5,1,2)", 0.625],
    ["=CRITBINOM(4,0.5,0.6875)", 2],
    ["=BINOMDIST(2.9,4.9,0.5,FALSE)", 0.375],
    ["=BINOMDIST(0,0,0.5,FALSE)", 1],
    ["=BINOMDIST(0,4,0,FALSE)", 1],
    ["=BINOMDIST(1,4,0,FALSE)", 0],
    ["=BINOMDIST(4,4,1,FALSE)", 1],
    ["=BINOMDIST(3,4,1,TRUE)", 0],
    ["=BINOMDIST(4,4,1,TRUE)", 1],
  ] as const)("preserves shared binomial callers and boundaries: %s", (formula, value) => {
    expect(calculate(formula)).toEqual({ kind: "number", value });
  });

  it.each(["=BINOMDIST(-1,4,0.5,FALSE)", "=BINOMDIST(5,4,0.5,FALSE)",
    "=BINOMDIST(1,4,-0.1,FALSE)", "=BINOMDIST(1,4,1.1,TRUE)"])("rejects invalid arguments: %s", formula => {
    expect(calculate(formula)).toEqual({ kind: "error", value: "#NUM!" });
  });

  it.each([
    ["=R.DBINOM(2,4,0.5,TRUE)", Math.log(0.375)],
    ["=R.PBINOM(2,4,0.5,TRUE,TRUE)", Math.log(0.6875)],
    ["=BINOMDIST(100,200,0.5,FALSE)", 0.05634847900925642],
    ["=BINOMDIST(100,200,0.5,TRUE)", 0.5281742395046282],
    ["=BINOMDIST(1,170,1e-200,FALSE)", 1.7e-198]
  ] as const)("retains logarithmic and large-count evaluation: %s", (formula, expected) => {
    const value = calculate(formula);
    expect(value.kind).toBe("number");
    if (value.kind === "number") expect(value.value / expected).toBeCloseTo(1, 12);
  });
});

describe("frequency", () => {
  it.each([
    { bins: [10, 20, 15, 5], counts: [5, 1, 2, 3, 4] },
    { bins: [5, 10, 15, 20], counts: [3, 5, 2, 1, 4] },
    { bins: [20, 15, 10, 5], counts: [1, 2, 5, 3, 4] },
    { bins: [10, 5, 10, 20], counts: [5, 3, 0, 3, 4] },
    { bins: [], counts: [15] }
  ])("keeps frequency counts aligned with thresholds $bins and overflow last", ({ bins, counts }) => {
    const data = [1, 7, 23, 12, 13, 90, 8, 78, 24, 16, 3, 4, 9, 7.7, 8.5];
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
      ...data.map((value, row) => ({ row, column: 0, value: { kind: "number" as const, value } })),
      ...bins.map((value, row) => ({ row, column: 1, value: { kind: "number" as const, value } })),
      ...counts.map((_, row) => ({ row, column: 2, value: { kind: "blank" as const },
        formula: `=INDEX(FREQUENCY(A1:A15,B1:B${Math.max(1, bins.length)}),${row + 1},1)` }))
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells.filter(cell => cell.column === 2).map(cell => cell.value))
      .toEqual(counts.map(value => ({ kind: "number", value })));
  });
});

describe("geomean", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  // Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // xlsx/tests/calc_tests/STATISTICAL/GEOMEAN.xlsx, Sheet1!E11/G11/M15.
  describe("GEOMEAN empty samples", () => {
    it.each([
      ["GEOMEAN(A1:A3)", "#NUM!"], ["GEOMEAN(C1:C2)", "#NUM!"],
      ["GEOMEAN(A1,A2)", "#NUM!"], ["GEOMEAN(A6)", "#NUM!"],
      ['GEOMEAN("x")', "#VALUE!"], ['GEOMEAN("2")', 2],
      ["GEOMEAN(A4:A5)", 4], ["GEOMEAN(A1:A6)", 4],
      ["GEOMEAN(0)", "#NUM!"], ["GEOMEAN(-2)", "#NUM!"],
      ["GEOMEAN(TRUE)", 1], ["GEOMEAN(FALSE)", "#NUM!"],
      ["GEOMEAN(NA())", "#N/A"], ["GEOMEAN(A7)", "#N/A"],
      ["GEOMEAN()", "#DIV/0!"],
      ["AVERAGE(C1:C2)", "#DIV/0!"], ["HARMEAN(C1:C2)", "#DIV/0!"],
      ["MEDIAN(C1:C2)", "#N/A"], ["MODE(C1:C2)", "#N/A"],
      ["COUNT(C1:C2)", 0], ["MIN(C1:C2)", 0], ["MAX(C1:C2)", 0]
    ] as const)("evaluates %s", (formula, expected) => {
      const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
        { row: 0, column: 0, value: { kind: "string", value: "x" } },
        { row: 1, column: 0, value: { kind: "boolean", value: true } },
        { row: 2, column: 0, value: { kind: "blank" } },
        { row: 3, column: 0, value: { kind: "number", value: 2 } },
        { row: 4, column: 0, value: { kind: "number", value: 8 } },
        { row: 5, column: 0, value: { kind: "string", value: "2" } },
        { row: 6, column: 0, value: { kind: "error", value: "#N/A" } },
        { row: 0, column: 1, value: { kind: "blank" }, formula: `=${formula}` }
      ] }] }, context, true);
      expect(result.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual(
        typeof expected === "number" ? { kind: "number", value: expected } : { kind: "error", value: expected }
      );
    });
  });
});

describe("loginv", () => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  };

  it.each([
    ["0,0,1", "#NUM!"],
    ["1,0,1", "#NUM!"],
    ["-0.1,0,1", "#NUM!"],
    ["1.1,0,1", "#NUM!"],
    ["0.5,0,0", "#NUM!"],
    ["0.5,0,-1", "#NUM!"],
    ["0.5,0,1", 1],
    ["0.5,-2,0.4", Math.exp(-2)],
    ["0.5,2,0.4", Math.exp(2)],
    ["0.15865525393145707,-1,2", Math.exp(-3)],
    ["0.8413447460685429,1,2", Math.exp(3)],
  ] as const)("LOGINV(%s) respects the Excel domain", (args, expected) => {
    const formula = `=LOGINV(${args})`;
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } },
      { row: 1, column: 0, formula: "=IFERROR(A1,99)", value: { kind: "blank" } }
    ] }] }, context, true);
    expect(book.sheets[0]!.cells[0]).toMatchObject({ formula, value: typeof expected === "number"
      ? { kind: "number", value: expect.closeTo(expected, 12) }
      : { kind: "error", value: expected } });
    expect(book.sheets[0]!.cells[1]!.value).toEqual({
      kind: "number", value: typeof expected === "number" ? expect.closeTo(expected, 12) : 99
    });
  });
});

describe("lognormdist", () => {
  it.each([
    ["LOGNORMDIST(0.5,LN(0.5),0.4)", { kind: "number", value: 0.5 }],
    ["LOGNORMDIST(1,0,0.4)", { kind: "number", value: 0.5 }],
    ["LOGNORMDIST(EXP(1),1,0.4)", { kind: "number", value: 0.5 }],
    ...["0,-1,0.4", "-1,-1,0.4", "0.5,-1,0", "0.5,-1,-0.4"].map(args =>
      [`LOGNORMDIST(${args})`, { kind: "error", value: "#NUM!" }] as const)
  ] as const)("evaluates %s with valid log-mean and domain checks", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [{
      row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" }
    }] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual(expected);
  });

  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  };

  it.each([
    ["LOGNORMDIST(.5,LN(.5),.4)", .5],
    ["LOGNORMDIST(1,0,.4)", .5],
    ["LOGNORMDIST(2,LN(2),.4)", .5],
    ["LOGNORMDIST(1,-1,1)", .8413447460685429],
    ["LOGNORMDIST(EXP(-2),-1,1)", .15865525393145707],
    ["R.PLNORM(.5,LN(.5),.4)", .5],
    ["of:=COM.MICROSOFT.LOGNORM.DIST(.5;LN(.5);.4;TRUE())", .5],
    ["LOGNORMDIST(0,-1,.4)", "#NUM!"],
    ["LOGNORMDIST(-1,-1,.4)", "#NUM!"],
    ["LOGNORMDIST(.5,-1,0)", "#NUM!"],
    ["LOGNORMDIST(.5,-1,-.4)", "#NUM!"]
  ] as const)("calculates %s", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Lifetimes", cells: [
      { row: 0, column: 0, formula: formula.startsWith("of:=") ? formula : `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
      ? { kind: "number", value: expect.closeTo(expected, 12) }
      : { kind: "error", value: expected });
  });
});

describe("poisson", () => {
  // At mean zero, all probability is concentrated at zero events.
  it.each([
    ["0,0,FALSE", 1],
    ["0,0,TRUE", 1],
    ["1,0,FALSE", 0],
    ["1,0,TRUE", 1],
    ["0.5,0,FALSE", 1],
    ["1.5,0,FALSE", 0],
    ["-1,0,FALSE", "#NUM!"],
    ["-1,0,TRUE", "#NUM!"],
    ["0,-1,FALSE", "#NUM!"],
    ["0,-1,TRUE", "#NUM!"]
  ] as const)("evaluates (%s)", (args, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [{
      row: 0, column: 0, formula: `=POISSON(${args})`, value: { kind: "blank" }
    }] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
      ? { kind: "number", value: expected }
      : { kind: "error", value: expected });
  });
});

describe("prob", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  // Excel caches #DIV/0! for paired text ranges in IronCalc's PROB.xlsx, Sheet1!O2:
  // https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/STATISTICAL/PROB.xlsx
  describe("PROB numeric observations", () => {
    it.each([
      ["PROB(A1:A2,B1:B2,1)", "#DIV/0!"],
      ["PROB(A1:A2,B1:B2,1,2)", "#DIV/0!"],
      ["PROB(C1:C2,D1:D2,2)", 0.75],
      ["PROB(C1:C2,D1:D2,1,2)", 1],
      ["PROB(C1:C2,E1:E2,1,2)", "#NUM!"],
      ["PROB({1,2},{-0.25,1.25},1,2)", "#NUM!"],
      ["PROB({1,2},{0,1},1,2)", 1],
      ["PROB(C1:C2,D1:D2,3)", 0],
      ["PROB(A1:A2,B1,1)", "#N/A"],
      ["PROB(A1:A2,{1,#VALUE!},1)", "#VALUE!"]
    ] as const)("evaluates %s", (formula, expected) => {
      const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
        { row: 0, column: 0, value: { kind: "string", value: "Hi" } },
        { row: 1, column: 0, value: { kind: "string", value: "ho" } },
        { row: 0, column: 1, value: { kind: "string", value: "hi" } },
        { row: 1, column: 1, value: { kind: "string", value: "ho" } },
        { row: 0, column: 2, value: { kind: "number", value: 1 } },
        { row: 1, column: 2, value: { kind: "number", value: 2 } },
        { row: 0, column: 3, value: { kind: "number", value: 0.25 } },
        { row: 1, column: 3, value: { kind: "number", value: 0.75 } },
        { row: 0, column: 4, value: { kind: "number", value: 0.25 } },
        { row: 1, column: 4, value: { kind: "number", value: 0.5 } },
        { row: 0, column: 5, value: { kind: "blank" }, formula: `=${formula}` }
      ] }] }, context, true);
      expect(result.sheets[0]!.cells.find(cell => cell.column === 5)).toMatchObject({
        formula: `=${formula}`,
        value: typeof expected === "number" ? { kind: "number", value: expected } : { kind: "error", value: expected }
      });
    });
  });
});

describe("rank", () => {
  describe.each(["RANK", "RANK.AVG"])("%s", name => {
    it.each([undefined, 0, 1])("requires membership and preserves ties (order %s)", order => {
      const numbers = [65, 90, 130, 70, 85, 120];
      const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Bids", cells: [
        ...[70, 85, 85, 120].map((value, row) => ({ row, column: 0, value: { kind: "number" as const, value } })),
        ...numbers.map((value, row) => ({ row, column: 1, value: { kind: "blank" as const },
          formula: `=${name}(${value},A1:A4${order === undefined ? "" : `,${order}`})` }))
      ] }] }, {
        own() {}, signal: new AbortController().signal,
        environment: { env: {}, locale: "C", timezone: "UTC" },
        limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
      }, true);
      expect(book.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value)).toEqual([
        ...Array.from({ length: 3 }, () => ({ kind: "error", value: "#N/A" })),
        { kind: "number", value: order === 1 ? 1 : 4 },
        { kind: "number", value: name === "RANK.AVG" ? 2.5 : 2 },
        { kind: "number", value: order === 1 ? 4 : 1 }
      ]);
    });
  });
});

describe("skew-population", () => {
  it.each([
    ["SKEWP(A7)", "#DIV/0!"],
    ["SKEWP(1)", "#DIV/0!"],
    ["SKEWP(1,2)", "#DIV/0!"],
    ["SKEWP(1,10)", "#DIV/0!"],
    ["SKEWP(A1:A5)", "#DIV/0!"],
    ["SKEWP({1;2})", "#DIV/0!"],
    ["SKEWP(5,5,5)", "#DIV/0!"],
    ["SKEWP(1,2,10)", 0.674555484545766],
    ["SKEWP(A1:A6)", 0.674555484545766],
    ["SKEWP(1,2,\"10\")", 0.674555484545766],
    ["SKEWP(1,2,3)", 0],
    ["SKEWP(1,2,1/0)", "#DIV/0!"],
    ["SKEW(1,2)", "#DIV/0!"],
    ["SKEW(1,2,10)", 1.6523167403329904],
    ["VARP(1)", 0], ["VARP(1,2)", 0.25],
    ["STDEVP(1)", 0], ["STDEVP(1,2)", 0.5],
    ["KURTP(1,2)", -2], ["KURT(1,2,10)", "#DIV/0!"]
  ] as const)("recalculates %s as %s", (expression, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, value: { kind: "number", value: 1 } },
      { row: 1, column: 0, value: { kind: "number", value: 2 } },
      { row: 2, column: 0, value: { kind: "boolean", value: true } },
      { row: 3, column: 0, value: { kind: "string", value: "10" } },
      { row: 4, column: 0, value: { kind: "blank" } },
      { row: 5, column: 0, value: { kind: "number", value: 10 } },
      { row: 0, column: 1, formula: `=${expression}`, value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" }
    }, true);
    expect(book.sheets[0]!.cells.at(-1)!.value).toEqual(typeof expected === "number"
      ? { kind: "number", value: expect.closeTo(expected, 13) }
      : { kind: "error", value: expected });
  });
});

describe("t-test", () => {
  function calculate(tails: string, type: string) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=TTEST({92;93;94;96;95},{102;103;104;106;107},${tails},${type})`, value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true).sheets[0]!.cells[0]!.value;
  }

  it.each([
    [1, 1], [1, 2], [1, 3], [2, 1], [2, 2], [2, 3]
  ])("truncates fractional selectors for tails %s and type %s", (tails, type) => {
    const expected = calculate(String(tails), String(type));
    expect(expected.kind).toBe("number");
    expect(calculate(String(tails + 0.2), String(type))).toEqual(expected);
    expect(calculate(String(tails), String(type + 0.3))).toEqual(expected);
    expect(calculate(String(tails + 0.9), String(type + 0.9))).toEqual(expected);
  });

  it.each([
    ["0.9", "3", "#NUM!"], ["-1.2", "3", "#NUM!"], ["3", "3", "#NUM!"],
    ["2", "0.9", "#NUM!"], ["2", "-1.2", "#NUM!"], ["2", "4", "#NUM!"],
    ["1/0", "3", "#DIV/0!"], ["2", "1/0", "#DIV/0!"]
  ])("preserves selector errors for tails %s and type %s", (tails, type, value) => {
    expect(calculate(tails, type)).toEqual({ kind: "error", value });
  });
});

describe("trimmean", () => {
  it.each([
    [0, 2971], [0.5799, 325], [0.5799999999999998, 325],
    [0.58, 100], [0.5800000000000001, 100], [0.5801, 100], [0.59, 100],
    [0.9999999999999999, 100]
  ] as const)("trims repair costs at percentage %s", (percent, expected) => {
    const repairs = Array.from({ length: 100 }, (_, i) => i < 71 ? 100 : 10000);
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Report", cells: [
      { row: 0, column: 0, formula: `=TRIMMEAN({${repairs.join(";")}},${percent})`, value: { kind: "blank" } },
      { row: 1, column: 0, formula: "=A1*100", value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 1, operations: 100000 }
    }, true);
    expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
      { kind: "number", value: expected }, { kind: "number", value: expected * 100 }
    ]);
  });
});
