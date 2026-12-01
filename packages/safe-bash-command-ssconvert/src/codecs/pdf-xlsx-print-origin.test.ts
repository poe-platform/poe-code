import {expect, it} from "vitest";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import type {CapabilityContext} from "../contracts.js";
import type {Workbook} from "../workbook.js";
import {defaultSsconvertLimits} from "../engine.js";
import {writePdf} from "./pdf.js";
import {pdfText} from "./pdf-text.test-support.js";

const context: CapabilityContext = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: defaultSsconvertLimits,
  fonts: {async resolve() {return suppliedDefaultFont().bytes;}}};
function workbook(format: "xlsx" | "biff" | "gnumeric" = "xlsx"): Workbook {
  return {sheets: [{id: "one", name: "Sheet1", view: {...(format === "gnumeric" ? {} : {[format]: true}), defaultRowHeight: 12.75},
    cells: [{row: 10, column: 2, value: {kind: "string", value: "body"}}]}]};
}
async function position(book: Workbook) {
  const result = await pdfText(await writePdf(book, [], context));
  expect(result.pdf.getPageCount()).toBe(1);
  return result.runs.find(run => run.text === "body")!.glyphs[0]!;
}

it.each(["xlsx", "biff"] as const)("preserves leading %s rows and columns while honoring explicit print origins", async format => {
  const book = workbook(format);
  const implicit = await position(book);
  const origin = await position({...book, names: [{name: "Print_Area", sheet: "one", expression: "Sheet1!$A$1:$C$11"}]});
  const cropped = await position({...book, names: [{name: "Print_Area", sheet: "one", expression: "Sheet1!$C$11:$C$11"}]});
  expect(implicit).toEqual(origin);
  expect(cropped.y - implicit.y).toBeCloseTo(127.5);
  expect(implicit.x - cropped.x).toBeCloseTo(96);
});

it.each(["xlsx", "biff"] as const)("collapses hidden leading %s rows and columns", async format => {
  const book = workbook(format), sheet = book.sheets[0]!;
  const full = await position(book);
  const hidden = await position({sheets: [{...sheet, rows: [{index: 0, repetitions: 5, hidden: true}],
    columns: [{index: 0, hidden: true}]}]});
  expect(hidden.y - full.y).toBeCloseTo(5 * 12.75);
  expect(full.x - hidden.x).toBeCloseTo(48);
});

it("retains Gnumeric's used-cell origin", async () => {
  const book = workbook("gnumeric"), sheet = book.sheets[0]!;
  expect(await position(book)).toEqual(await position({sheets: [{...sheet,
    cells: sheet.cells.map(cell => ({...cell, row: 0, column: 0}))}]}));
});

it.each(["xlsx", "biff"] as const)("ignores trailing allocated %s blank cells", async format => {
  const book = workbook(format), sheet = book.sheets[0]!;
  expect(await position({sheets: [{...sheet, cells: [...sheet.cells,
    {row: 1048575, column: 16383, value: {kind: "blank"}}]}]})).toEqual(await position(book));
});

it.each(["xlsx", "biff"] as const)("bounds work for a sparse %s sheet with a distant populated cell", async format => {
  const book = workbook(format), sheet = book.sheets[0]!;
  await expect(writePdf({sheets: [{...sheet, cells: sheet.cells.map(cell => ({...cell, row: 1048575}))}]}, [],
    {...context, limits: {...context.limits, workbookWork: 1000}})).rejects.toMatchObject({code: "resource-limit"});
});
