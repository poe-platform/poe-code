import {expect, it} from "vitest";
import {readGnumeric} from "./gnumeric.js";
import {writePdf} from "./pdf.js";
import {pdfText} from "./pdf-text.test-support.js";
import {defaultSsconvertLimits} from "../engine.js";
import type {CapabilityContext} from "../contracts.js";

const context: CapabilityContext = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: defaultSsconvertLimits};

it("prints actual column and row headings on both sides of a horizontal page break", async () => {
  const book = await readGnumeric(new TextEncoder().encode(`<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>Decorations</g:Name>
    <g:PrintInformation><g:titles value="1"/><g:grid value="1"/><g:vPageBreaks><g:break pos="2" type="manual"/></g:vPageBreaks></g:PrintInformation>
    <g:Cells><g:Cell Row="0" Col="0" ValueType="60">First</g:Cell><g:Cell Row="1" Col="3" ValueType="60">Last</g:Cell></g:Cells>
    </g:Sheet></g:Sheets></g:Workbook>`), context);
  const before = structuredClone(book);
  const {pdf, runs} = await pdfText(await writePdf(book, [], context));
  expect(pdf.getPageCount()).toBe(2);
  expect(runs.filter(run => run.page === 1).map(run => run.text)).toEqual(expect.arrayContaining(["A", "B", "1", "2", "First"]));
  expect(runs.filter(run => run.page === 2).map(run => run.text)).toEqual(expect.arrayContaining(["C", "D", "1", "2", "Last"]));
  expect(book).toEqual(before);
});
