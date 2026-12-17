import {expect, it} from "vitest";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import {readGnumeric} from "./gnumeric.js";
import {writePdf} from "./pdf.js";
import {pdfText} from "./pdf-text.test-support.js";
import {defaultSsconvertLimits} from "../engine.js";

const context = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: defaultSsconvertLimits,
  fonts: {async resolve() {return suppliedDefaultFont().bytes;}}};

it("exports each entire sheet on its own content-sized page, ignoring print settings", async () => {
  const book = await readGnumeric(new TextEncoder().encode(`<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>Sheet1</g:Name>
    <g:PrintInformation><g:Scale type="percentage" percentage="50"/><g:Header Left="" Middle="HEADER" Right=""/><g:Footer Left="" Middle="FOOTER" Right=""/>
    <g:hPageBreaks><g:break pos="60" type="manual"/></g:hPageBreaks></g:PrintInformation>
    <g:Cells><g:Cell Row="0" Col="0" ValueType="60">FIRST</g:Cell><g:Cell Row="120" Col="0" ValueType="60">LAST</g:Cell></g:Cells>
    </g:Sheet></g:Sheets></g:Workbook>`), context);
  const sheet = {...book.sheets[0]!, view: {defaultRowHeight: 12.75, defaultColumnWidth: 60}};
  const input = {...book, sheets: [sheet, {...sheet, id: "hidden", name: "Hidden", visibility: "hidden" as const}],
    names: [{name: "Print_Area", sheet: sheet.id, expression: "Sheet1!A1:A1"}]};
  const before = structuredClone(input);
  const normal = await pdfText(await writePdf(input, [], context));
  expect(normal.pdf.getPageCount()).toBe(1);
  expect(normal.runs.map(run => run.text)).toEqual(["HEADER", "FOOTER", "FIRST"]);
  const {pdf, runs} = await pdfText(await writePdf(input, [], context, {singlePageSheets: true}));
  expect(pdf.getPageCount()).toBe(2);
  expect(pdf.getPages().map(page => page.getSize())).toEqual([{width: 60, height: 1542.75}, {width: 60, height: 1542.75}]);
  expect(runs.map(run => run.text)).toEqual(["FIRST", "LAST", "FIRST", "LAST"]);
  expect(input).toEqual(before);
});
