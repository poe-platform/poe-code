import {expect, it} from "vitest";
import {parseXmlSteps} from "@poe-code/safe-fs/xml";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import type {CapabilityContext} from "../contracts.js";
import {defaultSsconvertLimits} from "../engine.js";
import {readXlsxStyles} from "./xlsx-styles.js";
import {writePdf} from "./pdf.js";
import {pdfText} from "./pdf-text.test-support.js";

const context: CapabilityContext = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: defaultSsconvertLimits,
  fonts: {async resolve() {return suppliedDefaultFont().bytes;}}};

it.each([false, true])("prints XLSX number formats without treating provenance as a rendering effect (explicit=%s)", async explicit => {
  const parser = parseXmlSteps(`<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${explicit ? '<numFmts><numFmt numFmtId="14" formatCode="yyyy-mm-dd"/></numFmts>' : ""}<cellXfs><xf numFmtId="14"/></cellXfs></styleSheet>`);
  let step = parser.next();
  while (!step.done) step = parser.next();
  const {cells: styles} = await readXlsxStyles(step.value, undefined, context);
  const cell = {row: 0, column: 0, value: {kind: "number" as const, value: 32874}, ...styles[0]!};
  expect(cell.style.xlsxExplicitNumberFormat).toBe(explicit);
  const book = {sheets: [{id: "Dates", name: "Dates", columns: [{index: 0, sizePoints: 150}], cells: [cell]}]};
  const before = structuredClone(book);
  const result = await pdfText(await writePdf(book, [], context));
  expect(result.pdf.getPageCount()).toBe(1);
  expect(result.runs.map(run => run.text)).toContain(explicit ? "1990-01-01" : "1/1/90");
  expect(book).toEqual(before);

  const unsupported = {...cell, style: {...cell.style, unsupportedEffect: true}};
  await expect(writePdf({sheets: [{...book.sheets[0]!, cells: [unsupported]}]}, [], context))
    .rejects.toThrow("PDF styled or merged cells");
});
