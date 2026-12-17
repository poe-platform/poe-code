import { describe, expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";

describe("regexextract", () => {
  const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 10000 } };
  function calculate(formula: string, supplied = context) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, supplied, true).sheets[0]!.cells[0]!.value;
  }

  // Microsoft's REGEXEXTRACT contract: modes 0/1/2, case flags 0/1, text results.
  it.each([
    ['REGEXEXTRACT("LonelyPlanet","[A-Z][a-z]+")', "Lonely"],
    ['REGEXEXTRACT("LonelyPlanet","[A-Z][a-z]+",0)', "Lonely"],
    ['REGEXEXTRACT("abc123","([a-z]+)([0-9]+)")', "abc123"],
    ['REGEXEXTRACT("éclair😀", ".+")', "éclair😀"],
    ['REGEXEXTRACT("ÉCLAIR", "éclair",0,1)', "ÉCLAIR"],
    ['INDEX(REGEXEXTRACT("a😀é", ".",1),1,2)', "😀"],
    ['INDEX(REGEXEXTRACT("a😀é", "(a)(😀)(é)",2),1,3)', "é"],
    ['REGEXEXTRACT(12345,"[0-9]+")', "12345"],
    ['REGEXEXTRACT("ABC","abc",,1)', "ABC"],
    ['REGEXEXTRACT("ABC","abc",0,TRUE)', "ABC"],
    ['REGEXEXTRACT("ABC","abc","0","1")', "ABC"],
    ['REGEXEXTRACT("abc","(?<=a)b(?=c)")', "b"],
    ['REGEXEXTRACT("abc","")', ""],
    ['INDEX(REGEXEXTRACT("LonelyPlanet","[A-Z][a-z]+",1),1,2)', "Planet"],
    ['INDEX(REGEXEXTRACT("a1b2","([a-z])([0-9])",2),1,2)', "1"],
    ['INDEX(REGEXEXTRACT("ab","((a)(b))",2),1,3)', "b"],
    ['INDEX(REGEXEXTRACT("a","(a)(b)?",2),1,2)', ""],
    ['INDEX(REGEXEXTRACT("b","(a)|(b)",2),1,1)', ""],
    ['INDEX(REGEXEXTRACT("ab","",1),1,3)', ""],
    ['INDEX(REGEXEXTRACT("ab","(?=.)|.",1),1,4)', "b"],
  ])("extracts text for %s", (formula, value) => {
    expect(calculate(formula)).toEqual({ kind: "string", value });
  });

  it.each([
    ['COLUMNS(REGEXEXTRACT("LonelyPlanet","[A-Z][a-z]+",1))', 2],
    ['ROWS(REGEXEXTRACT("LonelyPlanet","[A-Z][a-z]+",1))', 1],
    ['COLUMNS(REGEXEXTRACT("a","(a)(b)?",2))', 2],
    ['COLUMNS(REGEXEXTRACT("a1b2","([a-z])([0-9])",2))', 2],
    ['COLUMNS(REGEXEXTRACT("ab","",1))', 3],
  ])("preserves array dimensions in %s", (formula, value) => {
    expect(calculate(formula)).toEqual({ kind: "number", value });
  });

  it.each([
    ['REGEXEXTRACT("abc","z")', "#N/A"],
    ['REGEXEXTRACT("abc","z",1)', "#N/A"],
    ['REGEXEXTRACT("abc","(z)",2)', "#N/A"],
    ['REGEXEXTRACT("ABC","abc")', "#N/A"],
    ['REGEXEXTRACT("ABC","abc",0,0)', "#N/A"],
    ['REGEXEXTRACT("abc","[")', "#VALUE!"],
    ['REGEXEXTRACT("abc","(")', "#VALUE!"],
    ['REGEXEXTRACT("abc",")")', "#VALUE!"],
    ['REGEXEXTRACT("abc","[z-a]")', "#VALUE!"],
    ['REGEXEXTRACT("abc","a{3,2}")', "#VALUE!"],
    ['REGEXEXTRACT("abc","*a")', "#VALUE!"],
    ['REGEXEXTRACT("abc",CHAR(92))', "#VALUE!"],
    ['REGEXEXTRACT("abc","a",3)', "#VALUE!"],
    ['REGEXEXTRACT("abc","a",-1)', "#VALUE!"],
    ['REGEXEXTRACT("abc","a",0,2)', "#VALUE!"],
    ['REGEXEXTRACT("abc","a",0,-1)', "#VALUE!"],
    ['REGEXEXTRACT("abc","a","bad")', "#VALUE!"],
    ['REGEXEXTRACT(1/0,"a")', "#DIV/0!"],
    ['REGEXEXTRACT("abc",1/0)', "#DIV/0!"],
    ['REGEXEXTRACT("abc","a",1/0)', "#DIV/0!"],
    ['REGEXEXTRACT("abc","a",0,1/0)', "#DIV/0!"],
    ['REGEXEXTRACT("abc")', "#N/A"],
    ['REGEXEXTRACT("abc","a",0,0,0)', "#N/A"],
  ])("returns typed errors for %s", (formula, value) => {
    expect(calculate(formula)).toEqual({ kind: "error", value });
  });

  it("bounds backtracking, array allocation and aggregate extracted text", () => {
    expect(() => calculate('REGEXEXTRACT("aaaaaaaaaaaaaaaaaaaa","(a|aa)*b")',
      { ...context, limits: { ...context.limits, workbookWork: 200 } })).toThrow("work limit");
    expect(() => calculate('COLUMNS(REGEXEXTRACT("abc","",1))',
      { ...context, limits: { ...context.limits, cells: 3 } })).toThrow("array limit");
    expect(() => calculate('REGEXEXTRACT("😀","(.)",2)',
      { ...context, limits: { ...context.limits, outputBytes: 3 } })).toThrow("text limit");
    expect(() => calculate('REGEXEXTRACT("abc","((abc))",2)',
      { ...context, limits: { ...context.limits, outputBytes: 5 } })).toThrow("text limit");
  });

  it("preserves cancellation during matching", () => {
    const signal = new AbortController().signal;
    const reason = new Error("cancel regex extraction");
    let checks = 0;
    signal.throwIfAborted = () => { if (++checks === 100) throw reason; };
    expect(() => calculate('REGEXEXTRACT("aaaaaaaaaaaaaaaaaaaa","(a|aa)*b")', { ...context, signal })).toThrow(reason);
  });

  it("does not misreport unsupported matching features as Excel pattern errors", () => {
    expect(() => calculate('REGEXEXTRACT("a","\\p{L}")')).toThrow("Unsupported ssconvert feature");
  });
});

describe("regexreplace", () => {
  const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 10000 } };
  function calculate(formula: string, supplied = context) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
      { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "blank" } }
    ] }] }, supplied).sheets[0]!.cells[0]!.value;
  }

  it.each([
    ['=REGEXREPLACE("abc123","[0-9]+","X")', "abcX"],
    ['=REGEXREPLACE("a1b2","[0-9]","X")', "aXbX"],
    ['=REGEXREPLACE("abc","z","X")', "abc"],
    ['=REGEXREPLACE("aaaa","aa","X")', "XX"],
    ['=REGEXREPLACE("a1b2","[0-9]","X",2)', "a1bX"],
    ['=REGEXREPLACE("a1b2","[0-9]","X",-1)', "a1bX"],
    ['=REGEXREPLACE("a1b2","[0-9]","X",-3)', "a1b2"],
    ['=REGEXREPLACE("aAb","a","X",0,TRUE)', "XXb"],
    ['=REGEXREPLACE("a1b2","([a-z])([0-9])","$2$1")', "1a2b"],
    ['=REGEXREPLACE("ab","a","😀")', "😀b"],
    ['=REGEXREPLACE("ab","","X")', "XaXbX"],
    ['=REGEXREPLACE("a1b2","[0-9]","")', "ab"],
    ['=REGEXREPLACE("a1b2","[0-9]","é")', "aébé"],
  ])("replaces globally for %s", (formula, value) => {
    expect(calculate(formula)).toEqual({ kind: "string", value });
  });
  it("retains unknown-function and error propagation behavior", () => {
    expect(calculate('=REGEXMATCH("abc123","[0-9]+")')).toEqual({ kind: "error", value: "#NAME?" });
    expect(calculate('=REGEXREPLACE(1/0,"a","X")')).toEqual({ kind: "error", value: "#DIV/0!" });
    expect(calculate('=REGEXREPLACE("a","a")')).toEqual({ kind: "error", value: "#N/A" });
  });
  it("bounds matching work and replacement output", () => {
    expect(() => calculate('=REGEXREPLACE("aaaaaaaaaaaaaaaaaaaa","(a|aa)*b","X")',
      { ...context, limits: { ...context.limits, workbookWork: 200 } })).toThrow("work limit");
    expect(() => calculate('=REGEXREPLACE("aaaa","a","xxxxxxxx")',
      { ...context, limits: { ...context.limits, outputBytes: 20 } })).toThrow("text limit");
  });

  it.each([
    ['café42', '[0-9]+', 'X', 'caféX'],
    ['東京42', '[0-9]+', 'X', '東京X'],
    ['😀42東京7é', '[0-9]+', 'X', '😀X東京Xé'],
    ['😀42東京', '([0-9]+)', '$1$1', '😀4242東京'],
    ['😀42東京', '(.)', '$1$1', '😀😀4422東東京京'],
    ['😀é', '', 'X', 'X😀XéX'],
    ['😀é', '.', 'X', 'XX'],
    ['😀😀é', '(.)\\\\1', 'X', 'Xé'],
    ['😀42東京', '[0-9]+', '😀', '😀😀東京'],
    ['😀東京', '[0-9]+', 'X', '😀東京'],
  ])("preserves code points in %s", (input, pattern, replacement, value) => {
    expect(calculate(`=REGEXREPLACE("${input}","${pattern}","${replacement}")`)).toEqual({ kind: "string", value });
  });
  it.each([[2, '😀1éX東京'], [-1, '😀1éX東京'], [-3, '😀1é2東京']])("selects Unicode input occurrence %s", (occurrence, value) => {
    expect(calculate(`=REGEXREPLACE("😀1é2東京","[0-9]","X",${occurrence})`)).toEqual({ kind: "string", value });
  });
  // Excel REGEXREPLACE uses Unicode PCRE patterns, like REGEXTEST/REGEXEXTRACT.
  it.each([
    ['=REGEXREPLACE("café","é","X")', "cafX"],
    ['=REGEXREPLACE("😀😀é","😀+","X")', "Xé"],
    ['=REGEXREPLACE("東京大阪","(東京)(大阪)","$2$1")', "大阪東京"],
    ['=REGEXREPLACE("😀🙏é","[😀-🙏]+","X")', "Xé"],
    ['=REGEXREPLACE("éÉ","é","X",0,TRUE)', "XX"],
    ['=REGEXREPLACE("éé","é","X",-1)', "éX"],
    ['=REGEXREPLACE("abc","é","X")', "abc"],
  ])("matches Unicode replacement patterns: %s", (formula, value) => {
    expect(calculate(formula)).toEqual({ kind: "string", value });
  });
  it("counts Unicode pattern and source bytes together", () => {
    expect(() => calculate('=REGEXREPLACE(REPT("a",100),REPT("😀",100),"X")',
      { ...context, limits: { ...context.limits, inputBytes: 450 } })).toThrow("input byte limit");
  });
  it("bounds Unicode matching work and UTF-8 output", () => {
    expect(() => calculate('=REGEXREPLACE("😀aaaaaaaaaaaaaaaaaaaa","(a|aa)*b","X")',
      { ...context, limits: { ...context.limits, workbookWork: 200 } })).toThrow("work limit");
    expect(() => calculate('=REGEXREPLACE("😀😀","z","X")',
      { ...context, limits: { ...context.limits, outputBytes: 7 } })).toThrow("text limit");
  });
  it("uses Unicode folding for literals and backreferences", () => {
    expect(calculate('=REGEXREPLACE("😀aAéÉ","(.)\\\\1","X",0,TRUE)')).toEqual({ kind: "string", value: "😀XX" });
    expect(calculate('=REGEXREPLACE("😀kKK","k","X",0,TRUE)')).toEqual({ kind: "string", value: "😀XXX" });
  });
  it.each(["aaaaaaaaaaaaaaaaaaaa", "😀aaaaaaaaaaaaaaaaaaaa"])("preserves cancellation during matching %s", input => {
    const signal = new AbortController().signal;
    const reason = new Error("cancel regex replacement");
    let checks = 0;
    signal.throwIfAborted = () => { if (++checks === 100) throw reason; };
    expect(() => calculate(`=REGEXREPLACE("${input}","(a|aa)*b","X")`, { ...context, signal })).toThrow(reason);
  });
});

describe("search-tilde", () => {
  it.each([
    // Excel's saved FIND_SEARCH workbook, Sheet1!E29:E31.
    ['SEARCH("~","Hi ~Bang!",1)', 1],
    ['SEARCH("~","Hello",1)', 1],
    ['SEARCH("~d","My dear",1)', 4],
    ['SEARCH("~*","a*b")', 2],
    ['SEARCH("~?","a?b")', 2],
    ['SEARCH("~~","a~b")', 2],
    ['SEARCH("*d","My dear")', 1],
    ['SEARCH("~D","My dear")', 4],
    ['SEARCH("~d~","My dear")', 4],
    ['SEARCH("~😀","a😀b")', 2],
    ['SEARCH("~","Hello",3)', 3],
    ['SEARCH("~d","dear dear",2)', 6],
    ['SEARCH("~","abc",4)', 4],
    ['SEARCH("~","abc",5)', "#VALUE!"],
    ['SEARCH("~","abc",0)', "#VALUE!"],
    ['SEARCH("~","")', 1],
    ['SEARCH("~*","abc")', "#VALUE!"],
    ['SEARCH("~?","abc")', "#VALUE!"],
    ['SEARCH("~~","abc")', "#VALUE!"],
    ['SEARCH("~~~","a~b")', 2],
    ['SEARCH("?~d","xD")', 1],
    ['SEARCH("*~d","My dear")', 1],
    ['SEARCHB("~","Hello",3)', 3],
    ['SEARCHB("~D","My dear",2)', 4],
    ['SEARCH("~d","éD")', 2],
    ['SEARCHB("~d","éD")', 3],
    ['SEARCHB("~d","éD",2)', "#VALUE!"],
    ['SEARCHB("~d","éD",3)', 3],
    ['SEARCHB("~","abc",4)', "#VALUE!"],
    ['FIND("~","Hi ~Bang!")', 4],
    ['FIND("~","Hello")', "#VALUE!"],
    ['FIND("~d","My dear")', "#VALUE!"],
    ['FIND("~d","a~d")', 2],
    ['FINDB("~d","é~d")', 3],
    ['FIND("~*","a*b")', "#VALUE!"]
  ] as const)("recalculates %s with SEARCH tilde escapes and literal FIND", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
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
