import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
for (const manual of [false, true]) it.each([
  ["21.001cm", "29.7cm", "portrait", "9"],
  ["29.7cm", "21.001cm", "landscape", "9"],
  ["8.5in", "11in", "portrait", "1"],
  ["11in", "8.5in", "landscape", "1"],
  ["400pt", "600pt", "portrait", undefined],
  ["600pt", "400pt", "landscape", undefined]
])(`preserves ODS paper geometry (manual break: ${manual}): %s x %s %s`, async (width, height, orientation, paperSize) => {
  const input = readFileSync(new URL(`../../safe-bash-command-soffice/src/fixtures/merged-autofill${manual ? "-manual-break" : ""}.ods`, import.meta.url));
  const parts = readZipArchiveEntries(input);
  parts.set("styles.xml", new TextEncoder().encode(new TextDecoder().decode(parts.get("styles.xml"))
    .replaceAll('fo:page-width="21.001cm"', `fo:page-width="${width}"`)
    .replaceAll('fo:page-height="29.7cm"', `fo:page-height="${height}"`)
    .replaceAll('style:print-orientation="portrait"', `style:print-orientation="${orientation}"`)));
  const book = await readOdf(createStoredZipArchive(Object.fromEntries(parts)), context);
  const output = await createXlsxWriter("2008")(book, [], context);
  const sheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml")));
  const setup = Object.fromEntries(sheet.children.find(n => n.localName === "pageSetup")!.attributes.map(a => [a.name, a.value]));
  expect(setup.orientation).toBe(orientation);
  expect(setup.paperSize).toBe(paperSize);
  if (!paperSize) expect(setup).toMatchObject({ paperWidth: "400pt", paperHeight: "600pt" });
  expect(sheet.children.find(n => n.localName === "rowBreaks")?.children[0]?.attributes.find(a => a.name === "id")?.value).toBe(manual ? "45" : undefined);
  const reopened = await readXlsx(output, context);
  expect(reopened.sheets[0]!.merges).toEqual(book.sheets[0]!.merges);
  expect(reopened.sheets[0]!.cells.filter(c => c.value.kind !== "blank" || c.formula).map(c => [c.row, c.column, c.value, c.formula])).toEqual(book.sheets[0]!.cells.filter(c => c.value.kind !== "blank" || c.formula).map(c => [c.row, c.column, c.value, c.formula]));
});
