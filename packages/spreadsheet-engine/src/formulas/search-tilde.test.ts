import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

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
