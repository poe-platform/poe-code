import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const original = new Uint8Array(await readFile(new URL("./fixtures/custom-xml-mappings.xlsx", import.meta.url)));

it.each([false, true])("rejects XML schema and mapped-cell loss before exposing a workbook (source mode %s)", async sourceMode => {
  const input = original.slice();
  await expect(sourceMode ? readXlsx(input, context, true) : readXlsx(input, context)).rejects.toMatchObject({
    code: "unsupported-feature", message: expect.stringContaining("XML mappings")
  });
  expect(input).toEqual(original);
});

it("rejects mapped-cell bindings even without a workbook map relationship", async () => {
  const parts = readZipArchiveEntries(original);
  const path = "xl/_rels/workbook.xml.rels";
  const xml = new TextDecoder().decode(parts.get(path));
  const start = xml.indexOf('<Relationship Id="rId7"');
  expect(xml.slice(start, xml.indexOf("/>", start))).toContain("/xmlMaps");
  parts.set(path, new TextEncoder().encode(xml.slice(0, start) + xml.slice(xml.indexOf("/>", start) + 2)));
  await expect(readXlsx(createStoredZipArchive(Object.fromEntries(parts)), context)).rejects.toMatchObject({
    code: "unsupported-feature", message: expect.stringContaining("XML mappings")
  });
});

it.each(["2006", "2008"] as const)("round-trips ordinary cells and unrelated edits in XLSX %s", async edition => {
  const input = { sheets: [{ id: "1", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "string" as const, value: "Original" } }
  ] }] };
  const imported = await readXlsx(await createXlsxWriter(edition)(input, [], context), context);
  const edited = { ...imported, sheets: [{ ...imported.sheets[0]!, cells: [
    ...imported.sheets[0]!.cells, { row: 1, column: 1, value: { kind: "number" as const, value: 42 } }
  ] }] };
  const saved = await readXlsx(await createXlsxWriter(edition)(edited, [], context), context);
  expect(saved.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "string", value: "Original" }, { kind: "number", value: 42 }
  ]);
});
