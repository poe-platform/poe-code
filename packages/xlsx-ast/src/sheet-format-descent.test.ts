import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { SaxesParser } from "saxes";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const descentNamespace = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac";
const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const encoder = new TextEncoder(), decoder = new TextDecoder();

async function input(attribute: string, rootNamespaces = "", formatNamespaces = "") {
  const bytes = await createXlsxWriter("2006")({ sheets: [{ id: "s", name: "Data", cells: [] }] }, [], context);
  const entries = readZipArchiveEntries(bytes);
  entries.set("xl/worksheets/sheet1.xml", encoder.encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ${rootNamespaces}>
    <dimension ref="A1:B2"/>
    <sheetFormatPr baseColWidth="10" defaultColWidth="8.83203125" defaultRowHeight="15" ${formatNamespaces} ${attribute}/>
    <sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Label</t></is></c></row>
    <row r="2"><c r="B2"><v>42</v></c></row></sheetData>
  </worksheet>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const edition of ["2006", "2008"] as const) for (const prefix of ["x14ac", "descent"]) {
  for (const edited of [false, true]) it(`retains sheet-format descent (${edition}, ${prefix}, edit=${edited})`, async () => {
    // The local binding must win over a different binding on the worksheet.
    const bytes = await input(`${prefix}:dyDescent="0.2"`, `xmlns:${prefix}="urn:other"`, `xmlns:${prefix}="${descentNamespace}"`);
    const book = await readXlsx(bytes, context);
    const sheet = book.sheets[0]!;
    const expectedCells = sheet.cells.map(cell => edited && cell.row === 1 && cell.column === 1
      ? { ...cell, value: { kind: "number" as const, value: 99 } } : cell);
    const warnings: string[] = [];
    const output = await createXlsxWriter(edition)({ ...book, sheets: [{ ...sheet, cells: expectedCells }] }, [], {
      ...context, async diagnostic(message) { warnings.push(message.message); }
    });
    const entries = readZipArchiveEntries(output);
    let attributes: Record<string, string> | undefined, dimension: string | undefined;
    // Saxes resolves namespaces and rejects unbound prefixes independently of the XLSX reader.
    for (const [name, content] of entries) if (name.endsWith(".xml") || name.endsWith(".rels")) {
      const parser = new SaxesParser({ xmlns: true });
      parser.on("opentag", tag => {
        if (name !== "xl/worksheets/sheet1.xml") return;
        if (tag.local === "sheetFormatPr") attributes = Object.fromEntries(Object.values(tag.attributes)
          .filter(a => a.uri !== "http://www.w3.org/2000/xmlns/").map(a => [`{${a.uri}}${a.local}`, a.value]));
        if (tag.local === "dimension") dimension = tag.attributes.ref?.value;
      });
      parser.write(decoder.decode(content)).close();
    }
    expect(attributes).toEqual({ "{}baseColWidth": "10", "{}defaultColWidth": "8.83203125", "{}defaultRowHeight": "15",
      [`{${descentNamespace}}dyDescent`]: "0.2" });
    expect(dimension).toBe("A1:B2");
    expect(warnings).toEqual([]);
    const reopened = await readXlsx(output, context);
    expect(reopened.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })))
      .toEqual(expectedCells.map(({ row, column, value }) => ({ row, column, value })));
  });
}

it.each([
  ['x14ac:dyDescent="0.2"', 'xmlns:x14ac="urn:unsupported"', "x14ac:dyDescent"],
  ['dyDescent="0.2"', `xmlns:x14ac="${descentNamespace}"`, "dyDescent"],
  ['x14ac:unknown="0.2"', `xmlns:x14ac="${descentNamespace}"`, "x14ac:unknown"]
])("keeps diagnostics for unsupported sheet-format metadata %s", async (attribute, namespaces, name) => {
  const warnings: string[] = [];
  const book = await readXlsx(await input(attribute, namespaces), context);
  await createXlsxWriter("2006")(book, [], { ...context, async diagnostic(message) { warnings.push(message.message); } });
  expect(warnings).toEqual([`XLSX writer does not export sheet 'Data' metadata attribute 'sheetFormatPr.${name}'`]);
});
