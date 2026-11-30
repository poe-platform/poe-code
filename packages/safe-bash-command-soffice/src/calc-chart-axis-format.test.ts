import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice chart2/qa/extras/chart2dump/data/normal_column_chart.ods.
const original = readFileSync(new URL("./fixtures/normal-column-chart.ods", import.meta.url));
for (const type of ["bar", "line"]) for (const [style, linked, currency] of [
  ["N137", true, true], ["N0", true, true], ["N137", false, true], ["N0", false, false]
] as const) it(`${type} value axis uses ${style}, linked=${linked}`, async t => {
  const entries = readZipArchiveEntries(original);
  const xml = new TextDecoder().decode(entries.get("Object 1/content.xml")!);
  const start = xml.indexOf('<style:style style:name="ch7"'), end = xml.indexOf('</style:style>', start);
  assert.ok(start >= 0 && end > start);
  const axis = xml.slice(start, end).replace('style:data-style-name="N137"', `style:data-style-name="${style}"`)
    .replace('chart:link-data-style-to-source="true"', `chart:link-data-style-to-source="${linked}"`);
  entries.set("Object 1/content.xml", new TextEncoder().encode((xml.slice(0, start) + axis + xml.slice(end)).split('chart:class="chart:bar"').join(`chart:class="chart:${type}"`)));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const drawText = t.mock.method(Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>, "drawText");
  let reference: Uint8Array | undefined;
  for (const route of ["bytes", "file"]) {
    drawText.mock.resetCalls();
    const files = new Map([["/chart.ods", input]]), filesystem = new MemoryFileSystem();
    await filesystem.writeFile("/chart.ods", input);
    const args = ["--headless", "--convert-to", "pdf", "/chart.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem, stdout: { async write() {} }, stderr: { async write() {} }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : route);
    const labels = drawText.mock.calls.map(call => String(call.arguments[0]).trim());
    assert.ok(labels.includes(currency ? "2,000,000 Ft" : "2000000"), JSON.stringify(labels));
    assert.ok(labels.includes(currency ? "- Ft" : "0"), JSON.stringify(labels));
    const output = route === "bytes" ? files.get("/chart.pdf")! : await filesystem.readFile("/chart.pdf");
    assert.ok(PdfDocument.load(output).extractText().includes("4,399,120 Ft"), "table cells retain their currency format");
    if (reference) assert.deepEqual(output, reference);
    reference = output;
  }
});
