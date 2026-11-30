import {createStoredZipArchive, readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {readFileSync} from "node:fs";
import {expect, it, vi} from "vitest";
import {PDFPage} from "pdf-lib";
import {readOdf} from "@poe-code/spreadsheet-format-ods/odf";
import {createXlsxWriter, createXlsxStreamWriter, readXlsx} from "@poe-code/xlsx-ast/xlsx";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import {defaultSsconvertLimits} from "../engine.js";
import {writePdf} from "./pdf.js";

const context = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: {...defaultSsconvertLimits, cells: 100},
  fonts: {async resolve() {return suppliedDefaultFont().bytes;}}};

it.each([false, true])("preserves the finite blank form perimeter beyond data (populated=%s)", async populated => {
  const input = readFileSync(new URL("../fixtures/ods/finite-blank-border.ods", import.meta.url));
  const entries = readZipArchiveEntries(input);
  if (populated) {
    let xml = new TextDecoder().decode(entries.get("content.xml")!).split(" />").join("/>");
    xml = xml.replace('<table:table-cell table:style-name="ce9"/>', '<table:table-cell table:style-name="ce9" office:value-type="string" office:string-value="Item"/>')
      .replace('<table:table-cell table:style-name="ce12" table:number-columns-repeated="3"/>',
        ['Qty', 'Price', 'Total'].map(value => `<table:table-cell table:style-name="ce12" office:value-type="string" office:string-value="${value}"/>`).join(''))
      .replace('<table:table-cell table:style-name="ce14"/>', '<table:table-cell table:style-name="ce14" office:value-type="string" office:string-value="Note"/>')
      .replace('<table:table-row table:style-name="ro1" table:number-rows-repeated="10">',
        '<table:table-row table:style-name="ro1"><table:table-cell/>' + ['Tea', '2', '3', '6', 'ok'].map(value =>
          `<table:table-cell office:value-type="string" office:string-value="${value}"/>`).join('') +
        '</table:table-row><table:table-row table:style-name="ro1" table:number-rows-repeated="9">');
    entries.set("content.xml", new TextEncoder().encode(xml));
  }
  const source = await readOdf(populated ? createStoredZipArchive(Object.fromEntries(entries)) : input, context);
  const lines = vi.spyOn(PDFPage.prototype, "drawLine");
  try {
    await writePdf(source, [], context);
    expect(lines.mock.calls).toHaveLength(34);
    lines.mockClear();
    await writePdf({...source, names: [...source.names ?? [], {name: "Print_Area", sheet: source.sheets[0]!.id,
      expression: "Sheet1!B2:F13", position: {sheet: source.sheets[0]!.id, row: 0, column: 0}}]}, [], context);
    expect(lines.mock.calls).toHaveLength(34);
    lines.mockClear();
    const exported = await createXlsxWriter("2008")(source, [], context);
    const chunks: Uint8Array[] = [];
    for await (const chunk of createXlsxStreamWriter("2008")({metadata: {...source, sheets: source.sheets.map(sheet => ({...sheet, cells: []}))},
      async *cells() {yield* source.sheets[0]!.cells;}}, [], context)) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(exported));
    const reopened = await readXlsx(exported, context);
    expect(reopened.sheets[0]!.cells.some(cell => cell.row === 12 && cell.column === 5)).toBe(true);
    await writePdf(reopened, [], context);
    expect(lines.mock.calls.length).toBe(34);
    expect(reopened.sheets[0]!.cells.filter(cell => cell.value.kind !== "blank")).toHaveLength(populated ? 10 : 0);
  } finally {lines.mockRestore();}
});
