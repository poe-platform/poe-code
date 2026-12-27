import { expect, it, vi } from "vitest";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const reads = vi.hoisted(() => ({ cells: 0 }));
vi.mock("./cell-storage.js", async original => {
  const actual = await original<typeof import("./cell-storage.js")>();
  return { ...actual, createXlsxCellStorage(context: CapabilityContext) {
    const storage = actual.createXlsxCellStorage(context);
    return { ...storage, sheet(number: number) {
      const sheet = storage.sheet(number);
      return { ...sheet, get size() { return sheet.size; }, get(index: number) { reads.cells++; return sheet.get(index); } };
    } };
  } };
});
const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
function fixture(cells: string) {
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s" Type="${rel}/worksheet" Target="sheet.xml"/></Relationships>`,
    "xl/sheet.xml": `<worksheet xmlns="${ns}"><sheetData><row r="1">${cells}</row></sheetData></worksheet>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}
function backing(): CapabilityContext {
  return { ...context, createWorkingStorage() {
    const bytes = new Uint8Array(4 * 1024 * 1024); let end = 8;
    return { allocate(length) { const at = end; end += length; expect(end).toBeLessThanOrEqual(bytes.length); return at; },
      async read(at, length) { return bytes.slice(at, at + length); }, async write(at, value) { bytes.set(value, at); }, async close() {} };
  } };
}
it("reads only nearby stored cells for disjoint array assignments", async () => {
  const input = fixture(Array.from({ length: 64 }, (_, index) => `<c r="A${index + 1}"><f t="array" ref="A${index + 1}:B${index + 1}">{1,2}</f><v>1</v></c><c r="B${index + 1}"><v>2</v></c>`).join(""));
  const expected = await readXlsx(input, context); reads.cells = 0;
  expect(await readXlsx(input, backing())).toEqual(expected);
  expect(reads.cells).toBeLessThan(64 * 8);
});
it.each([false, true].flatMap(stored => [0, 8].map(unrelated => ({ stored, unrelated }))))(
  "preserves duplicate coordinates, contained replacements and refused partial arrays ($stored, $unrelated unrelated cells)", async ({ stored, unrelated }) => {
  const prefix = Array.from({ length: unrelated }, (_, index) => `<c r="Z${index + 1}"><v>42</v></c>`).join("");
  const input = fixture(prefix + '<c r="B2"><f>99</f><v>99</v></c><c r="B2"><v>7</v></c>' +
    '<c r="A2"><f t="array" ref="A2:B2">{1,2}</f><v>1</v></c>' +
    '<c r="B2"><f>88</f><v>88</v></c>' +
    '<c r="B2"><f t="array" ref="B2:C2">{8,9}</f><v>8</v></c>' +
    '<c r="A2"><f t="array" ref="A2:C2">{3,4,5}</f><v>3</v></c>' +
    '<c r="B2"><v>4</v></c><c r="C2"><v>5</v></c>' +
    '<c r="A1"><f t="array" ref="A1">6</f><v>6</v></c><c r="A1"><f>7</f><v>7</v></c>');
  const book = await readXlsx(input, stored ? backing() : context), sheet = book.sheets[0]!;
  expect(sheet.formulaGroups).toMatchObject([{ range: { startRow: 1, endRow: 1, startColumn: 0, endColumn: 2 }, expression: "={3,4,5}" }]);
  expect(sheet.cells.filter(cell => cell.column < 3).map(cell => [cell.row, cell.column, cell.value, cell.formula])).toEqual([
    [1, 1, { kind: "number", value: 4 }, undefined], [1, 0, { kind: "number", value: 3 }, "={3,4,5}"],
    [1, 2, { kind: "number", value: 5 }, undefined], [0, 0, { kind: "number", value: 7 }, "=7"]
  ]);
  expect(sheet.cells.filter(cell => cell.column === 25)).toHaveLength(unrelated);
  for (const edition of ["2006", "2008"] as const) {
    const restored = await readXlsx(await createXlsxWriter(edition)(book, [], context), context);
    expect(restored.sheets[0]!.formulaGroups).toEqual(sheet.formulaGroups);
  }
});
