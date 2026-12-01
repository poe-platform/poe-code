import {describe, expect, it} from "vitest";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import {readGnumeric} from "./gnumeric.js";
import {writePdf} from "./pdf.js";
import {pdfText} from "./pdf-text.test-support.js";
import {defaultSsconvertLimits} from "../engine.js";

const context = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: defaultSsconvertLimits,
  fonts: {async resolve() {return suppliedDefaultFont().bytes;}}};
describe.each(["odf", "xlsx", "biff"])("%s empty pages", format => {
  const rendering = {skipEmptyPages: format !== "odf"};
  async function workbook(breaks = "") {
    const book = await readGnumeric(new TextEncoder().encode(`<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>Sheet1</g:Name>
      <g:PrintInformation><g:Header Left="" Middle="" Right=""/><g:Footer Left="" Middle="Page &amp;[PAGE] of &amp;[PAGES]" Right=""/>${breaks}</g:PrintInformation>
      <g:Cells><g:Cell Row="0" Col="0" ValueType="60">FIRST</g:Cell><g:Cell Row="120" Col="0" ValueType="60">LAST</g:Cell></g:Cells>
      </g:Sheet></g:Sheets></g:Workbook>`), context);
    return {...book, sheets: book.sheets.map(sheet => ({...sheet, view: {...sheet.view, [format]: true}}))};
  }
  if (format === "xlsx") it("preserves generic XLSX export pagination", async () => {
    expect((await pdfText(await writePdf(await workbook(), [], context))).pdf.getPageCount()).toBe(3);
  });
  it.each([false, true])("removes an interior empty page before numbering (explicit range: %s)", async explicit => {
    let book = await workbook();
    if (explicit) book = {...book, names: [{name: "Print_Area", sheet: book.sheets[0]!.id, expression: "Sheet1!A1:A121"}]};
    const {pdf, runs} = await pdfText(await writePdf(book, [], context, rendering));
    expect(pdf.getPageCount()).toBe(2);
    expect(runs.map(run => run.text)).toEqual(["Page 1 of 2", "FIRST", "Page 2 of 2", "LAST"]);
  });
  it("filters empty regions with manual breaks and preserves explicit blank selections", async () => {
    const book = await workbook('<g:hPageBreaks><g:break pos="60" type="manual"/></g:hPageBreaks>');
    expect((await pdfText(await writePdf(book, [], context, rendering))).pdf.getPageCount()).toBe(2);
    const selected = {...await workbook(), names: [{name: "Print_Area", sheet: book.sheets[0]!.id, expression: "Sheet1!A61:A62"}]};
    const {pdf, runs} = await pdfText(await writePdf(selected, [], context, rendering));
    expect(pdf.getPageCount()).toBe(1);
    expect(runs.map(run => run.text)).toEqual(["Page 1 of 1"]);
  });
  it("omits paint-only regions inside the used rectangle", async () => {
    const book = await workbook(), sheet = book.sheets[0]!;
    const style = {gnumeric: {name: "Style", namespace: "http://www.gnumeric.org/v10.dtd", attributes: [
      {name: "Shade", namespace: "", value: "1"}, {name: "Back", namespace: "", value: "FFFF:0000:0000"}
    ], children: [], text: ""}};
    const painted = {...book, sheets: [{...sheet, cells: [...sheet.cells, {row: 60, column: 0, value: {kind: "blank" as const}, style}]}]};
    expect((await pdfText(await writePdf(painted, [], context, rendering))).pdf.getPageCount()).toBe(2);
  });

  it.each([
    {value: "", formula: undefined, pages: 2},
    {value: "", formula: undefined, richText: [{start: 0, end: 0, attributes: {}}], pages: 3},
    {value: "", formula: undefined, richText: [{start: 0, end: 0, attributes: {bold: 1}}], pages: 3},
    {value: " ", formula: undefined, pages: 3},
    {value: "", formula: '= ""', pages: 3}
  ])("distinguishes empty literals from whitespace and formulas: %j", async ({value, formula, richText, pages}) => {
    const book = await workbook(), sheet = book.sheets[0]!;
    const input = {...book, sheets: [{...sheet, cells: [...sheet.cells,
      {row: 60, column: 0, value: {kind: "string" as const, value}, ...(richText ? {richText} : {}), ...(formula === undefined ? {} : {formula})}]}]};
    const {pdf, runs} = await pdfText(await writePdf(input, [], context, rendering));
    expect(pdf.getPageCount()).toBe(pages);
    expect(runs.filter(run => run.text.startsWith("Page ")).map(run => run.text))
      .toEqual(Array.from({length: pages}, (_, index) => `Page ${index + 1} of ${pages}`));
  });

});
