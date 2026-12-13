import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/chart2dump/data/normal_column_chart.ods.
// SHA256: 99fb5e2958e3427f2064778a5e72982a42b48bce84a1e33bda501d0d9596ede3.
const original = readFileSync(new URL("./fixtures/normal-column-chart.ods", import.meta.url));
for (const exporter of ["ods", "xlsx", "libreoffice"]) for (const type of exporter === "ods" ? ["bar", "line"] : ["bar"]) for (const [style, linked, currency] of [
  ["N137", true, true], ["N0", true, true], ["N137", false, true], ["N0", false, false]
] as const) it(`${exporter} ${type} value axis uses ${style}, linked=${linked}`, async t => {
  const extension = exporter === "ods" ? "ods" : "xlsx";
  const entries = readZipArchiveEntries(original);
  const xml = new TextDecoder().decode(entries.get("Object 1/content.xml")!);
  const start = xml.indexOf('<style:style style:name="ch7"'), end = xml.indexOf('</style:style>', start);
  assert.ok(start >= 0 && end > start);
  const axis = xml.slice(start, end).replace('style:data-style-name="N137"', `style:data-style-name="${style}"`)
    .replace('chart:link-data-style-to-source="true"', `chart:link-data-style-to-source="${linked}"`);
  entries.set("Object 1/content.xml", new TextEncoder().encode((xml.slice(0, start) + axis + xml.slice(end)).split('chart:class="chart:bar"').join(`chart:class="chart:${type}"`)));
  let input = createStoredZipArchive(Object.fromEntries(entries));
  if (exporter === "libreoffice") {
    // Native LibreOffice 26.8 export of the same pinned ODS fixture.
    const native = readZipArchiveEntries(readFileSync(new URL("./fixtures/normal-column-chart-libreoffice.xlsx", import.meta.url)));
    const path = "xl/charts/chart1.xml";
    const chart = new TextDecoder().decode(native.get(path)!);
    const start = chart.indexOf("<c:numFmt", chart.indexOf("<c:valAx>")), end = chart.indexOf("/>", start);
    assert.ok(start >= 0 && end > start);
    let numberFormat = chart.slice(start, end).replace('sourceLinked="1"', `sourceLinked="${linked ? 1 : 0}"`);
    if (style === "N0") numberFormat = '<c:numFmt formatCode="0"' + numberFormat.slice(numberFormat.indexOf(" sourceLinked="));
    native.set(path, new TextEncoder().encode(chart.slice(0, start) + numberFormat + chart.slice(end)));
    input = createStoredZipArchive(Object.fromEntries(native));
  } else if (extension === "xlsx") {
    const files = new Map([["/chart.ods", input]]);
    const result = await runSofficeCli(["--convert-to", "xlsx", "/chart.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    input = files.get("/chart.xlsx")!;
    if (style === "N0" && linked) {
      // A linked axis must use the live cells even when its saved format differs.
      const exported = readZipArchiveEntries(input);
      const path = "xl/charts/odf1-1.xml";
      const chart = new TextDecoder().decode(exported.get(path)!);
      const start = chart.indexOf("<c:numFmt", chart.indexOf("<c:valAx>")), end = chart.indexOf("/>", start);
      assert.ok(start >= 0 && end > start);
      exported.set(path, new TextEncoder().encode(chart.slice(0, start) + '<c:numFmt formatCode="0" sourceLinked="true"/>' + chart.slice(end + 2)));
      input = createStoredZipArchive(Object.fromEntries(exported));
    }
  }
  const drawText = t.mock.method(Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>, "drawText");
  let reference: Uint8Array | undefined;
  // The command delegates to the file API; retain parity once per exporter and chart type.
  for (const route of style === "N137" && linked ? ["bytes", "file", "command"] : ["bytes"]) {
    drawText.mock.resetCalls();
    const files = new Map([[`/chart.${extension}`, input]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, `/chart.${extension}`, input);
    const args = ["--headless", "--convert-to", "pdf", `/chart.${extension}`];
    let stderr = "";
    const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    const result = route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {
      filesystem:filesystem, ...io
    }) : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs:filesystem,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const labels = drawText.mock.calls.map(call => String(call.arguments[0]).trim());
    assert.ok(labels.includes(currency ? "2,000,000 Ft" : "2000000"), JSON.stringify(labels));
    assert.ok(labels.includes(currency ? "- Ft" : "0"), JSON.stringify(labels));
    assert.ok(!labels.includes(currency ? "2000000" : "2,000,000 Ft"), "source linking and explicit overrides take precedence");
    for (const value of [0, 2000000, 4000000, 6000000, 8000000, 10000000]) {
      const label = currency ? value === 0 ? "- Ft" : `${value.toLocaleString("en-US")} Ft` : String(value);
      const call = drawText.mock.calls.find(call => String(call.arguments[0]).trim() === label);
      assert.ok(call, `axis contains ${label}`);
      assert.ok(call.arguments[1]!.x! >= 0, `${label} must fit inside the chart, x=${call.arguments[1]!.x}`);
    }
    const output = route === "bytes" ? files.get("/chart.pdf")! : await readFuseFile(filesystem, "/chart.pdf");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 2);
    for (let page = 0; page < 2; page++) assert.equal(pdf.getPage(page).evaluateDisplayList().images.length, 1);
    assert.ok(pdf.extractText().includes("4,399,120 Ft"), "table cells retain their currency format");
    if (reference) assert.deepEqual(output, reference);
    reference = output;
  }
});
