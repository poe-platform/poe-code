import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
const sheetName = "Print's titles", reference = "'Print''s titles'!";

for (const edition of ["2006", "2008"] as const) for (const edited of [false, true]) for (const localSheetId of [0, 1])
it.each([
  ["rows", reference + "$1:$2"],
  ["columns", reference + "$A:$B"],
  ["both", reference + "$1:$2," + reference + "$A:$B"]
])(`preserves %s print titles (${edition}, edit=${edited}, sheet=${localSheetId})`, async (_kind, expression) => {
  const names = [
    { name: "_xlnm.Print_Titles", localSheetId: String(localSheetId), expression },
    { name: "Print_Titles", localSheetId: String(localSheetId), expression: "42" },
    { name: "Print_Titles", expression: "43" },
    { name: "_xlnm.Print_Area", localSheetId: String(localSheetId), expression: reference + "$A$1:$B$2" }
  ];
  const parts = {
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${[0, 1].map(index =>
      `<sheet name="${index === localSheetId ? sheetName : "Other"}" sheetId="${index + 1}" r:id="s${index}"/>`).join("")}</sheets><definedNames>${names.map(name =>
      `<definedName name="${name.name}"${name.localSheetId === undefined ? "" : ` localSheetId="${name.localSheetId}"`}>${name.expression}</definedName>`).join("")}</definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}">${[0, 1].map(index =>
      `<Relationship Id="s${index}" Type="${rel}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}</Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData/></worksheet>`,
    "xl/worksheets/sheet2.xml": `<worksheet xmlns="${ns}"><sheetData/></worksheet>`
  };
  const warnings: string[] = [];
  const runContext = { ...context, async diagnostic(message: { message: string }) { warnings.push(message.message); } };
  const input = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const book = await readXlsx(input, runContext);
  const sheets = book.sheets.map((sheet, index) => edited && index === localSheetId
    ? { ...sheet, cells: [{ row: 4, column: 4, value: { kind: "number" as const, value: 99 } }] } : sheet);
  const output = await createXlsxWriter(edition)({ ...book, sheets }, [], runContext);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("xl/workbook.xml")!));
  const exported = xml.children.find(node => node.localName === "definedNames")!.children.map(node => {
    const attributes = Object.fromEntries(node.attributes.map(attribute => [attribute.name, attribute.value]));
    return { name: attributes.name, localSheetId: attributes.localSheetId, expression: node.text };
  });
  for (const name of names) expect(exported).toContainEqual(name);
  expect(exported.filter(name => name.name === "_xlnm.Print_Titles")).toHaveLength(1);
  expect(warnings).toEqual([]);
  const reopened = await readXlsx(output, runContext);
  expect(reopened.sheets[localSheetId]!.cells.map(({ row, column, value }) => ({ row, column, value })))
    .toEqual(sheets[localSheetId]!.cells.map(({ row, column, value }) => ({ row, column, value })));
});
