import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

// LibreOffice 26.8 XLSX export of core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573
// chart2/qa/extras/chart2dump/data/percent_stacked_bar_chart.ods, with chart:vertical=false.
const original = readFileSync(new URL("./fixtures/percent-stacked-column-chart-libreoffice.xlsx", import.meta.url));
for (const direction of ["col", "bar"]) for (const [format, linked, expected] of [
  ["[$-40E]0.00%", "1", "100.00%"],
  ["[$-40E]0.00%", "0", "100.00%"],
  ["0.0%", "1", "100.0%"],
  ['0&quot; Ft&quot;', "0", "1 Ft"]
] as const) it(`renders XLSX percent-stacked ${direction} axis with ${format}, linked=${linked}`, async t => {
  const entries = readZipArchiveEntries(original), path = "xl/charts/chart1.xml";
  const xml = new TextDecoder().decode(entries.get(path)!);
  const saved = '<c:numFmt formatCode="[$-40E]0.00%" sourceLinked="1"/>';
  assert.ok(xml.includes(saved));
  assert.ok(xml.includes('<c:barDir val="col"/>'));
  entries.set(path, new TextEncoder().encode(xml.replace(saved, `<c:numFmt formatCode="${format}" sourceLinked="${linked}"/>`)
    .replace('<c:barDir val="col"/>', `<c:barDir val="${direction}"/>`)));
  const input = createStoredZipArchive(Object.fromEntries(entries)), snapshot = Uint8Array.from(input);
  const files = new Map([["/chart.xlsx", input]]);
  const texts = t.mock.method(Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>, "drawText");
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/chart.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const labels = texts.mock.calls.map(call => String(call.arguments[0]).trim());
  assert.ok(labels.includes(expected), JSON.stringify(labels));
  assert.ok(labels.includes(expected === "1 Ft" ? "0 Ft" : expected === "100.0%" ? "0.0%" : "0.00%"));
  if (expected !== "1 Ft") assert.ok(!labels.includes("1 Ft"), "normalized axis does not inherit source currency");
  assert.ok(PdfDocument.load(files.get("/chart.pdf")!).extractText().includes("4,399,120 Ft"), "table retains currency");
  const sentinel = new TextEncoder().encode("existing destination");
  files.set("/chart.pdf", sentinel);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/chart.xlsx"], files).exitCode, 1);
  assert.deepEqual(files.get("/chart.pdf"), sentinel);
  assert.deepEqual(input, snapshot);
});
