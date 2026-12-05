import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createXlsxWriter, createXlsxStreamWriter } from "./xlsx.js";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";

for (const [style, linked, currency] of [["N137", true, true], ["N0", true, true], ["N137", false, true], ["N0", false, false]] as const)
for (const streamed of [false, true]) it.each(["2006", "2008"] as const)(`exports the embedded ODS column chart with live bindings in XLSX %s (source: ${streamed}, style: ${style}, linked: ${linked})`, async edition => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = readFileSync(new URL("../../safe-bash-command-soffice/src/fixtures/normal-column-chart.ods", import.meta.url));
  const modified = readZipArchiveEntries(input);
  const content = new TextDecoder().decode(modified.get("Object 1/content.xml")!);
  const start = content.indexOf('<style:style style:name="ch7"'), end = content.indexOf('</style:style>', start);
  const axis = content.slice(start, end).replace('style:data-style-name="N137"', `style:data-style-name="${style}"`)
    .replace('chart:link-data-style-to-source="true"', `chart:link-data-style-to-source="${linked}"`);
  modified.set("Object 1/content.xml", new TextEncoder().encode(content.slice(0, start) + axis + content.slice(end)));
  const book = await readOdf(createStoredZipArchive(Object.fromEntries(modified)), context);
  const source = { metadata: { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [] })) },
    async *cells(id: string) {
      for (const cell of book.sheets.find(sheet => sheet.id === id)!.cells) {
        const scalar = { ...cell, value: cell.cachedResult ?? cell.value };
        delete scalar.formula; delete scalar.formulaGroup;
        yield scalar;
      }
    } };
  const chunks: Uint8Array[] = [];
  if (streamed) for await (const chunk of createXlsxStreamWriter(edition)(source, [], context)) chunks.push(chunk);
  const bytes = streamed ? Buffer.concat(chunks) : await createXlsxWriter(edition)(book, [], context);
  const entries = readZipArchiveEntries(bytes);
  const text = (name: string) => new TextDecoder().decode(entries.get(name)!);
  const chart = text("xl/charts/odf1-1.xml");
  const valueAxis = chart.slice(chart.indexOf("<c:valAx>"), chart.indexOf("</c:valAx>"));
  expect(valueAxis).toContain(`sourceLinked="${linked ? 1 : 0}"`);
  expect(valueAxis).toContain(currency ? 'Ft' : 'formatCode="General"');
  if (currency) expect(valueAxis).toContain('#,##0');
  expect(chart).toContain("Annaul Revenue");
  expect(chart).toContain("c:barChart");
  expect(chart).toContain("'Mo_példa_06_a'!$E$11:$G$11");
  expect(chart).toContain("'Mo_példa_06_a'!$D$14:$D$14");
  expect(chart).toContain("c:multiLvlStrRef");
  expect(chart).toContain("a:gradFill");
  expect(chart).toContain('ang="3600000"');
  expect(chart).toContain("c:manualLayout");
  expect(chart).toContain("a:blipFill");
  expect(text("xl/charts/_rels/odf1-1.xml.rels")).toContain("/image");
  const original = readZipArchiveEntries(input);
  const media = [...entries].filter(([name]) => name.startsWith("xl/media/"));
  expect(media).toHaveLength(3);
  for (const [, bytes] of media) expect([...original.values()].some(value => Buffer.from(value).equals(bytes))).toBe(true);
  expect(text("xl/drawings/odf1.xml")).toContain("<xdr:row>15</xdr:row>");
  expect(text("xl/drawings/_rels/odf1.xml.rels")).toContain("../charts/odf1-1.xml");
  expect(text("xl/worksheets/_rels/sheet1.xml.rels")).toContain("../drawings/odf1.xml");
  expect(text("xl/worksheets/sheet1.xml")).toContain("<drawing ");
});

it("keeps multiple chart relationships distinct and rejects missing bitmap data before writing", async () => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const book = await readOdf(readFileSync(new URL("../../safe-bash-command-soffice/src/fixtures/normal-column-chart.ods", import.meta.url)), context);
  const sheet = book.sheets[0]!;
  const frame = sheet.unsupportedRecords!.find(record => record.kind === "frame")!;
  const multiple = { ...book, sheets: [{ ...sheet, unsupportedRecords: [...sheet.unsupportedRecords!, frame] }] };
  const entries = readZipArchiveEntries(await createXlsxWriter("2008")(multiple, [], context));
  expect(entries.has("xl/charts/odf1-1.xml")).toBe(true);
  expect(entries.has("xl/charts/odf1-2.xml")).toBe(true);
  const drawing = new TextDecoder().decode(entries.get("xl/drawings/odf1.xml")!);
  expect(drawing).toContain('r:id="rId1"');
  expect(drawing).toContain('r:id="rId2"');
  const broken = { ...book, unsupportedRecords: book.unsupportedRecords!.filter(record => record.kind !== "embedded-resource") };
  let bytes = 0;
  await expect((async () => {
    for await (const chunk of createXlsxStreamWriter("2008")(broken, [], context)) bytes += chunk.length;
  })()).rejects.toMatchObject({ code: "unsupported-feature" });
  expect(bytes).toBe(0);
});

it.each([false, true])("keeps chart axis number styles separate from cell styles (display alias: %s)", async alias => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = readFileSync(new URL("../../safe-bash-command-soffice/src/fixtures/normal-column-chart.ods", import.meta.url));
  const entries = readZipArchiveEntries(input);
  let content = new TextDecoder().decode(entries.get("Object 1/content.xml")!);
  const start = content.indexOf('<style:style style:name="ch7"'), end = content.indexOf('</style:style>', start);
  let axis = content.slice(start, end).replace('chart:link-data-style-to-source="true"', 'chart:link-data-style-to-source="false"');
  if (alias) axis = axis.replace('style:name="ch7"', 'style:name="axis-format" style:display-name="ch7"');
  content = (content.slice(0, start) + axis + content.slice(end)).replace('</office:automatic-styles>',
    '<style:style style:name="ch7" style:family="table-cell" style:data-style-name="N0"/></office:automatic-styles>');
  entries.set("Object 1/content.xml", new TextEncoder().encode(content));
  const book = await readOdf(createStoredZipArchive(Object.fromEntries(entries)), context);
  const output = readZipArchiveEntries(await createXlsxWriter("2008")(book, [], context));
  const chart = new TextDecoder().decode(output.get("xl/charts/odf1-1.xml")!);
  const valueAxis = chart.slice(chart.indexOf("<c:valAx>"), chart.indexOf("</c:valAx>"));
  expect(valueAxis).toContain('sourceLinked="0"');
  expect(valueAxis).toContain('Ft');
  expect(valueAxis).toContain('#,##0');
});
