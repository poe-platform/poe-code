import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { gnode } from "./xlsx-metadata.js";
import { createXlsxWriter, createXlsxStreamWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const filter = '<autoFilter ref="A1:B4"><filterColumn colId="0" hiddenButton="0" showButton="1"><filters blank="0"><filter val="North"/></filters></filterColumn></autoFilter>';

function xmlContent(node: XmlElement): unknown {
  return { name: node.localName, namespace: node.namespace, text: node.text,
    attributes: Object.fromEntries(node.attributes.map(attr => [attr.name, attr.value])),
    children: node.children.map(xmlContent) };
}

for (const edition of ["2006", "2008"] as const) for (const edit of [false, true]) {
  it(`preserves raw filters without loss warnings (${edition}, cell edit: ${edit})`, async () => {
    const relationship = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
    const sheetXml = `<worksheet xmlns="${namespace}"><sheetData>${["Region", "North", "South", "East"].map((region, index) =>
      `<row r="${index + 1}"${index > 1 ? ' hidden="1"' : ""}><c r="A${index + 1}" t="inlineStr"><is><t>${region}</t></is></c><c r="B${index + 1}"><v>${index * 10}</v></c></row>`).join("")}</sheetData>${filter}</worksheet>`;
    const parts = {
      "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${relationship}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      "xl/workbook.xml": `<workbook xmlns="${namespace}" xmlns:r="${relationship}"><sheets><sheet name="Sales" sheetId="1" r:id="s"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${relationship}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": sheetXml
    };
    const book = await readXlsx(createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, xml]) =>
      [name, new TextEncoder().encode(xml)]))), context);
    const sheet = book.sheets[0]!;
    expect(sheet.unsupportedRecords?.map(record => record.kind)).toEqual(expect.arrayContaining(["autoFilter", "Filters"]));
    const edited = { ...book, sheets: [{ ...sheet, cells: sheet.cells.map(cell =>
      edit && cell.row === 1 && cell.column === 1 ? { ...cell, value: { kind: "number" as const, value: 99 } } : cell) }] };
    for (const streaming of [false, true]) {
      const diagnostics: string[] = [];
      const ctx: CapabilityContext = { ...context, diagnostic: async diagnostic => { diagnostics.push(diagnostic.message); } };
      let bytes: Uint8Array;
      if (streaming) {
        const chunks: Uint8Array[] = [];
        for await (const chunk of createXlsxStreamWriter(edition)(edited, [], ctx)) chunks.push(chunk);
        bytes = Buffer.concat(chunks);
      } else bytes = await createXlsxWriter(edition)(edited, [], ctx);
      const output = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")!));
      expect(output.children.filter(node => node.localName === "autoFilter").map(xmlContent))
        .toEqual(parseXml(sheetXml).children.filter(node => node.localName === "autoFilter").map(xmlContent));
      const rows = output.children.find(node => node.localName === "sheetData")!.children;
      expect(rows.filter(node => node.attributes.some(attr => attr.localName === "hidden" && attr.value === "1"))
        .map(node => node.attributes.find(attr => attr.localName === "r")!.value)).toEqual(["3", "4"]);
      const reopened = await readXlsx(bytes, context);
      expect(reopened.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })))
        .toEqual(edited.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })));
      expect(diagnostics).toEqual([]);
    }
  });
}

for (const edition of ["2006", "2008"] as const) for (const unsupported of [false, true]) {
  it(`exports normalized filters and reports unsupported fields (${edition}, unsupported: ${unsupported})`, async () => {
    const diagnostics: string[] = [];
    const ctx: CapabilityContext = { ...context, diagnostic: async diagnostic => { diagnostics.push(diagnostic.message); } };
    const bytes = await createXlsxWriter(edition)({ sheets: [{ id: "s", name: "Sales", cells: [], unsupportedRecords: [{
      source: "Gnumeric_XmlIO:sax", kind: "Filters", disposition: "retained", data: gnode("Filters", {}, [
        gnode("Filter", { Area: "A1:B4" }, [
          gnode("Field", { Index: 0, Type: "expr", Op0: "eq", Value0: "60", ValueType0: "North" }),
          ...(unsupported ? [gnode("Field", { Index: 1, Type: "unknown" })] : [])
        ]), ...(unsupported ? [gnode("Filter", { Area: "D1:E4" })] : [])
      ])
    }] }] }, [], ctx);
    const output = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")!));
    expect(output.children.filter(node => node.localName === "autoFilter").map(xmlContent)).toEqual(
      parseXml(`<worksheet xmlns="${namespace}"><autoFilter ref="A1:B4"><filterColumn colId="0"><customFilters><customFilter operator="equal" val="North"/></customFilters></filterColumn></autoFilter></worksheet>`).children.map(xmlContent));
    expect(diagnostics).toEqual(unsupported ? [
      "XLSX writer does not export sheet 'Sales' filter field '1' type 'unknown'",
      "XLSX writer does not export sheet 'Sales' additional filter 'D1:E4'"
    ] : []);
  });
}
