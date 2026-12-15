import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { readXlsx } from "@poe-code/xlsx-ast";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
  maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };

async function settings(bytes: Uint8Array) {
  const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
  let content = "";
  for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === "content.xml")!, limits, context.signal))
    content += new TextDecoder().decode(chunk);
  const root = parseXml(content), spreadsheet = root.children.find(node => node.localName === "body")!.children[0]!;
  const calculation = spreadsheet.children.find(node => node.localName === "calculation-settings")!;
  return Object.fromEntries(calculation.attributes.map(attribute => [attribute.name, attribute.value]));
}

// Independently enumerated; the first seven results also match cache-free LibreOffice 24.2.7.2.
it.each(["strict", "extended"] as const)("exports XLSX wildcard criteria in %s ODS", async profile => {
  const source = await readXlsx(await readFile(new URL("./fixtures/wildcard-criteria/minimal.xlsx", import.meta.url)), context);
  const sheet = source.sheets[0]!;
  const extra = [
    '=COUNTIF(A2:A5,"a~?")', '=SUMIF(A2:A5,"a~~",B2:B5)',
    '=COUNTIFS(A2:A5,"a~*")', '=SUMIFS(B2:B5,A2:A5,"a~?")',
    '=AVERAGEIF(A2:A5,"a*",B2:B5)', '=AVERAGEIFS(B2:B5,A2:A5,"a?")'
  ];
  const book = { ...source, sheets: [{ ...sheet, cells: [...sheet.cells,
    ...extra.map((formula, index) => ({ row: index + 7, column: 5, formula, value: { kind: "blank" as const } }))] }] };
  const before = structuredClone(book), bytes = await createOdfWriter(profile)(book, [], context);
  expect(await settings(bytes)).toMatchObject({ "table:use-wildcards": "true", "table:use-regular-expressions": "false" });
  expect(book).toEqual(before);
  const reopened = await readOdf(bytes, context);
  const uncached = { ...reopened, sheets: reopened.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
    if (!cell.formula) return cell;
    const { cachedResult: ignored, ...rest } = cell;
    return { ...rest, value: { kind: "blank" as const } };
  }) })) };
  const recalculated = recalculateWorkbook(uncached, context, true);
  expect(recalculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual([1, 10, 10, 3, 100, 1, 100, 1, 30, 1, 20, 25, 20].map(value => ({ kind: "number", value })));
  expect(await settings(await createOdfWriter(profile)(reopened, [], context)))
    .toMatchObject({ "table:use-wildcards": "true", "table:use-regular-expressions": "false" });
});

it.each([
  ["wildcards", 'table:use-wildcards="true" table:use-regular-expressions="false"', "true", "false"],
  ["literal", 'table:use-wildcards="false" table:use-regular-expressions="false"', "false", "false"],
  ["regular expressions", 'table:use-wildcards="false" table:use-regular-expressions="true"', "false", "true"],
  ["numeric booleans", 'table:use-wildcards="1" table:use-regular-expressions="0"', "1", "0"],
  ["wildcards omitted", 'table:use-regular-expressions="false"', undefined, "false"],
  ["regular expressions omitted", 'table:use-wildcards="true"', "true", undefined],
  ["default settings", "", undefined, undefined],
  ["no settings", undefined, undefined, undefined],
  ["unrelated namespace", 'other:use-wildcards="true" other:use-regular-expressions="false"', undefined, undefined]
] as const)("preserves native ODS %s matching mode", async (_name, attributes, wildcards, regex) => {
  const bytes = createStoredZipArchive({ "content.xml": new TextEncoder().encode(
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
    'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:other="urn:other">' +
    '<office:body><office:spreadsheet>' + (attributes === undefined ? "" :
      `<table:calculation-settings ${attributes} table:case-sensitive="true" table:search-criteria-must-apply-to-whole-cell="false"/>`) +
    '<table:table table:name="Data"/></office:spreadsheet></office:body></office:document-content>'
  ) });
  const book = await readOdf(bytes, context);
  for (const profile of ["strict", "extended"] as const) {
    const exported = await settings(await createOdfWriter(profile)(book, [], context));
    expect(exported["table:use-wildcards"]).toBe(wildcards);
    expect(exported["table:use-regular-expressions"]).toBe(regex);
    expect(exported["table:case-sensitive"]).toBe(attributes === undefined ? undefined : "true");
    expect(exported["table:search-criteria-must-apply-to-whole-cell"]).toBe(attributes === undefined ? undefined : "false");
  }
});
