import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createXlsxWriter, createXlsxStreamWriter } from "./xlsx.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, MPL-2.0:
// chart2/qa/extras/chart2dump/data/percent_stacked_column_chart.ods, unmodified.
// SHA256: 84cd4f898787996eb4bd707c5ae177a3682bd46b52cd7589b90a7288a13bda14.
const original = readFileSync(new URL("../../safe-bash-command-soffice/src/fixtures/percent-stacked-column-chart.ods", import.meta.url));
const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

for (const edition of ["2006", "2008"] as const) for (const streamed of [false, true])
it(`exports percentage column grouping, live ranges and hatch fill (${edition}, streamed: ${streamed})`, async () => {
  const book = await readOdf(original, context);
  const chunks: Uint8Array[] = [];
  if (streamed) for await (const chunk of createXlsxStreamWriter(edition)(book, [], context)) chunks.push(chunk);
  const bytes = streamed ? Buffer.concat(chunks) : await createXlsxWriter(edition)(book, [], context);
  const entries = readZipArchiveEntries(bytes);
  const chart = new TextDecoder().decode(entries.get("xl/charts/odf1-1.xml")!);
  expect(chart).toContain('<c:grouping val="percentStacked"');
  expect(chart).toContain('<c:overlap val="100"');
  expect(chart).toContain("'Mo_példa_06_a'!$E$9:$G$10");
  for (const row of [11, 12, 13, 14]) {
    expect(chart).toContain(`'Mo_példa_06_a'!$E$${row}:$G$${row}`);
    expect(chart).toContain(`'Mo_példa_06_a'!$D$${row}:$D$${row}`);
  }
  const axis = chart.slice(chart.indexOf("<c:valAx>"), chart.indexOf("</c:valAx>"));
  expect(axis).toContain('formatCode="0.00%" sourceLinked="0"');
  expect(chart).toContain('<a:pattFill prst="lgGrid"><a:fgClr><a:srgbClr val="800000"');
  expect(chart).toContain('<a:bgClr><a:srgbClr val="FFFFFF"><a:alpha val="0"');
  expect(chart).toContain("a:gradFill");
  expect(chart).toContain("a:blipFill");
});

for (const [before, after, supported] of [
  ['chart:percentage="true"', 'chart:percentage="true" chart:stacked="true"', true],
  ['chart:percentage="true"', 'chart:percentage="false"', true],
  ['draw:fill="hatch"', 'draw:fill="hatch" draw:fill-hatch-solid="true" draw:fill-color="#123456"', true],
  ['chart:percentage="true"', 'chart:percentage="false" chart:stacked="true"', false],
  ['chart:percentage="true"', 'chart:percentage="true" chart:vertical="true"', false],
  ['chart:percentage="true"', 'chart:percentage="true" chart:three-dimensional="true"', false],
  ['draw:rotation="900"', 'draw:rotation="450"', false],
  ['draw:distance="0.076cm"', 'draw:distance="0cm"', false],
  ['draw:distance="0.076cm"', 'draw:distance="1cm"', false],
  ['draw:style="double"', 'draw:style="triple"', false],
  ['draw:fill-hatch-name="Red_20_Crossed_20_0_20_Degrees"', 'draw:fill-hatch-name="missing"', false]
] as const) it(`preserves export validation for ${after}`, async () => {
  const entries = readZipArchiveEntries(original);
  for (const name of ["Object 1/content.xml", "Object 1/styles.xml"]) {
    entries.set(name, new TextEncoder().encode(new TextDecoder().decode(entries.get(name)!).replace(before, after)));
  }
  const book = await readOdf(createStoredZipArchive(Object.fromEntries(entries)), context);
  let bytes = 0;
  const exportBook = async () => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of createXlsxStreamWriter("2008")(book, [], context)) { bytes += chunk.length; chunks.push(chunk); }
    return readZipArchiveEntries(Buffer.concat(chunks));
  };
  if (supported) {
    const output = await exportBook();
    const chart = new TextDecoder().decode(output.get("xl/charts/odf1-1.xml")!);
    expect(chart).toContain(`val="${after.includes('percentage="false"') ? "clustered" : "percentStacked"}"`);
    if (after.includes('fill-hatch-solid="true"')) expect(chart).toContain('<a:bgClr><a:srgbClr val="123456"/>');
  } else {
    await expect(exportBook()).rejects.toMatchObject({ code: "unsupported-feature" });
    expect(bytes).toBe(0);
  }
});
