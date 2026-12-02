import {expect, it, vi} from "vitest";
import {PDFDocument, PDFPage} from "pdf-lib";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import type {CapabilityContext} from "../contracts.js";
import type {Workbook} from "../workbook.js";
import {defaultSsconvertLimits} from "../engine.js";
import {writePdf} from "./pdf.js";

const context: CapabilityContext = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: defaultSsconvertLimits,
  fonts: {async resolve() {return suppliedDefaultFont().bytes;}}};
function workbook(shade = "1", background = "FFFF:FFFF:0"): Workbook {
  const style = {gnumeric: {name: "Style", namespace: "http://www.gnumeric.org/v10.dtd",
    attributes: [{name: "Shade", namespace: "", value: shade}, {name: "Back", namespace: "", value: background}], children: [], text: ""}};
  return {sheets: [{id: "one", name: "Sheet1", view: {xlsx: true}, cells: [
    {row: 0, column: 0, value: {kind: "string", value: "body"}},
    {row: 100, column: 1, value: {kind: "blank"}, style}]}]};
}

it("prints trailing filled XLSX blanks identically to a populated extent anchor", async () => {
  const book = workbook(), sheet = book.sheets[0]!;
  const rectangles = vi.spyOn(PDFPage.prototype, "drawRectangle");
  try {
    const pdf = await PDFDocument.load(await writePdf(book, [], context));
    const paint = [...rectangles.mock.calls];
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    expect(paint).toHaveLength(1);
    expect(paint[0]![0]!.color).toMatchObject({red: 1, green: 1, blue: 0});
    rectangles.mockClear();
    const control = await PDFDocument.load(await writePdf({...book, sheets: [{...sheet,
      cells: sheet.cells.map(cell => cell.row === 100 ? {...cell, value: {kind: "string", value: "END"}} : cell)}]}, [], context));
    expect(control.getPageCount()).toBe(pdf.getPageCount());
    expect(rectangles.mock.calls).toEqual(paint);
  } finally {rectangles.mockRestore();}
});

it.each(["rows", "columns", "print-area"])("excludes filled blanks outside visible %s", async exclusion => {
  const book = workbook(), sheet = book.sheets[0]!;
  const input: Workbook = exclusion === "print-area"
    ? {...book, names: [{name: "Print_Area", sheet: sheet.id, expression: "Sheet1!$A$1"}]}
    : {...book, sheets: [{...sheet, [exclusion]: [{index: exclusion === "rows" ? 100 : 1, hidden: true}]}]};
  const rectangles = vi.spyOn(PDFPage.prototype, "drawRectangle");
  try {
    expect((await PDFDocument.load(await writePdf(input, [], context))).getPageCount()).toBe(1);
    expect(rectangles).not.toHaveBeenCalled();
  } finally {rectangles.mockRestore();}
});

it.each([["0", "FFFF:FFFF:0"], ["1", "FFFF:FFFF:0:0"]])("ignores unpainted or transparent blanks (%s, %s)", async (shade, background) => {
  expect((await PDFDocument.load(await writePdf(workbook(shade, background), [], context))).getPageCount()).toBe(1);
});

it.each(["rows", "columns"])("does not expand whole-axis fills on %s", async axis => {
  const book = workbook(), sheet = book.sheets[0]!;
  const input: Workbook = {...book, sheets: [{...sheet, cells: [sheet.cells[0]!], [axis]: [{index: 0,
    repetitions: axis === "rows" ? 1048576 : 16384, style: sheet.cells[1]!.style}]}]};
  expect((await PDFDocument.load(await writePdf(input, [], context))).getPageCount()).toBe(1);
});

it.each(["visible", "rows", "columns", "transparent", "unpainted", "text"])("skips fill-only explicit XLSX pages while retaining text (%s)", async mode => {
  const book = workbook(mode === "unpainted" ? "0" : "1", mode === "transparent" ? "FFFF:FFFF:0:0" : "FFFF:FFFF:0");
  const sheet = book.sheets[0]!;
  const selected: Workbook = {...book, names: [{name: "Print_Area", sheet: sheet.id, expression: "Sheet1!$A$1:$B$101"}],
    sheets: [{...sheet, cells: sheet.cells.map(cell => mode === "text" && cell.row === 100 ? {...cell, value: {kind: "string", value: "END"}} : cell),
      ...(mode === "rows" || mode === "columns" ? {[mode]: [{index: mode === "rows" ? 100 : 1, hidden: true}]} : {})}]};
  const rectangles = vi.spyOn(PDFPage.prototype, "drawRectangle");
  try {
    expect((await PDFDocument.load(await writePdf(selected, [], context, {skipEmptyPages: true}))).getPageCount()).toBe(mode === "text" ? 2 : 1);
    expect(rectangles.mock.calls).toHaveLength(mode === "text" ? 1 : 0);
  } finally {rectangles.mockRestore();}
});
