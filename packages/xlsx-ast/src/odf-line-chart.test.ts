import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createXlsxWriter, createXlsxStreamWriter, readXlsx } from "./xlsx.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0):
// chart2/qa/extras/chart2dump/data/percent_stacked_line_chart_lines_and_points.ods.
// SHA256: 3ff84e91e114500c30a7092b132b8aca71a6c47958a3c2121ba9dcbdf889f472.
const original = readFileSync(new URL("../../safe-bash-command-soffice/src/fixtures/percent-stacked-line-chart.ods", import.meta.url));
const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

function changed(before: string, after: string): Uint8Array {
  const entries = readZipArchiveEntries(original);
  const content = new TextDecoder().decode(entries.get("Object 2/content.xml")!);
  expect(content).toContain(before);
  entries.set("Object 2/content.xml", new TextEncoder().encode(content.replaceAll(before, after)));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const edition of ["2006", "2008"] as const) for (const streamed of [false, true])
it(`preserves explicit major-grid colors (${edition}, streamed: ${streamed})`, async () => {
  const outputs: Map<string, Uint8Array>[] = [];
  for (const color of ["b3b3b3", "ff0000"]) {
    const input = changed('<style:graphic-properties svg:stroke-color="#b3b3b3"/>',
      `<style:graphic-properties svg:stroke-color="#${color}"/>`);
    const book = await readOdf(input, context);
    const chunks: Uint8Array[] = [];
    if (streamed) for await (const chunk of createXlsxStreamWriter(edition)(book, [], context)) chunks.push(chunk);
    const bytes = streamed ? Buffer.concat(chunks) : await createXlsxWriter(edition)(book, [], context);
    const entries = readZipArchiveEntries(bytes);
    const chart = new TextDecoder().decode(entries.get("xl/charts/odf1-1.xml")!);
    const grid = `<c:majorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>`;
    expect(chart).toContain(grid);
    // Everything except the grid color, including grouping, ranges and cells, stays identical.
    entries.set("xl/charts/odf1-1.xml", new TextEncoder().encode(chart.replace(grid, "")));
    outputs.push(entries);
  }
  expect(outputs[1]).toEqual(outputs[0]);
});

for (const edition of ["2006", "2008"] as const) for (const streamed of [false, true]) for (const percentage of [true, false])
it(`exports live ODS line charts (${edition}, streamed: ${streamed}, percentage: ${percentage})`, async () => {
  const book = await readOdf(percentage ? original : changed('chart:percentage="true"', 'chart:percentage="false"'), context);
  const chunks: Uint8Array[] = [];
  if (streamed) for await (const chunk of createXlsxStreamWriter(edition)(book, [], context)) chunks.push(chunk);
  const bytes = streamed ? Buffer.concat(chunks) : await createXlsxWriter(edition)(book, [], context);
  const entries = readZipArchiveEntries(bytes);
  const chart = new TextDecoder().decode(entries.get("xl/charts/odf1-1.xml")!);
  expect(chart).toContain(`<c:lineChart><c:grouping val="${percentage ? "percentStacked" : "standard"}"`);
  expect(chart).not.toContain("c:barChart");
  expect(chart).not.toContain("c:gapWidth");
  expect(chart.split('<c:smooth val="0"/></c:ser>').length - 1).toBe(4);
  expect(chart).toContain('<c:crossBetween val="midCat"');
  expect(chart).toContain("'Mo_példa_06_a'!$E$10:$H$10");
  for (const [i, symbol, color] of [[0, "square", "004586"], [1, "diamond", "ff420e"], [2, "triangle", "ffd320"], [3, "triangle", "ff7f00"]] as const) {
    expect(chart).toContain(`'Mo_példa_06_a'!$E$${11 + i}:$H$${11 + i}`);
    expect(chart).toContain(`'Mo_példa_06_a'!$D$${11 + i}:$D$${11 + i}`);
    expect(chart).toContain(`<a:ln w="28800"><a:solidFill><a:srgbClr val="${color}"`);
    expect(chart).toContain(`<c:marker><c:symbol val="${symbol}"/><c:size val="8"/><c:spPr><a:solidFill><a:srgbClr val="${color}"`);
  }
  const axis = chart.slice(chart.indexOf("<c:valAx>"), chart.indexOf("</c:valAx>"));
  if (percentage) expect(axis).toContain('formatCode="0.00%" sourceLinked="0"');
  else { expect(axis).toContain("Ft"); expect(axis).not.toContain("%"); expect(axis).toContain('sourceLinked="1"'); }
  const drawing = new TextDecoder().decode(entries.get("xl/drawings/odf1.xml")!);
  expect(drawing).toContain('<xdr:ext cx="9393840" cy="4969080"');
  expect(drawing).toContain('<xdr:absoluteAnchor><xdr:pos x="237240" y="2734920"/>');
  const reopened = await readXlsx(bytes, context);
  expect(reopened.sheets[0]!.cells.filter(c => c.formula)).toHaveLength(38);
  expect(reopened.sheets[0]!.cells.filter(c => c.value.kind !== "blank").map(c => [c.row, c.column, c.value]))
    .toEqual(book.sheets[0]!.cells.filter(c => c.value.kind !== "blank").map(c => [c.row, c.column, c.value]));
});

for (const [before, after] of [
  ['chart:class="chart:line"', 'chart:class="chart:pie"'],
  ['chart:percentage="true"', 'chart:percentage="true" chart:three-dimensional="true"'],
  ['chart:symbol-name="square"', 'chart:symbol-name="unsupported"'],
  ['chart:symbol-width="0.25cm"', 'chart:symbol-width="1cm"'],
  ['chart:symbol-type="named-symbol"', 'chart:symbol-type="image"']
]) it(`rejects unsupported line features before writing bytes: ${after}`, async () => {
  const book = await readOdf(changed(before!, after!), context);
  let written = 0;
  await expect((async () => {
    for await (const bytes of createXlsxStreamWriter("2008")(book, [], context)) written += bytes.length;
  })()).rejects.toMatchObject({ code: "unsupported-feature" });
  expect(written).toBe(0);
});
