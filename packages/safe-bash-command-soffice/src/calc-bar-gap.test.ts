import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/data/xlsx/column-style.xlsx. Only the drawing anchor is changed
// to A14:H30 with zero offsets, keeping the chart wholly on one printed page.
const original = readFileSync(new URL("./fixtures/column-gap.xlsx", import.meta.url));

it("honors XLSX gapWidth across all async routes without changing column values or centers", async t => {
  const page = Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>;
  const rectangles = t.mock.method(page, "drawRect");
  let geometry: unknown;
  let previous: Uint8Array | undefined;
  for (const gap of [0, 269, 500, undefined]) {
    const entries = readZipArchiveEntries(original), path = "xl/charts/chart1.xml";
    const xml = new TextDecoder().decode(entries.get(path));
    const plot = parseXml(xml).children.find(node => node.localName === "chart")!.children.find(node => node.localName === "plotArea")!;
    const bar = plot.children.find(node => node.localName === "barChart")!;
    const setting = bar.children.find(node => node.localName === "gapWidth")!;
    const element = `<${setting.name} val="${setting.attributes.find(attr => attr.localName === "val")!.value}"/>`;
    assert.ok(xml.includes(element));
    entries.set(path, new TextEncoder().encode(xml.replace(element, gap === undefined ? "" : `<${setting.name} val="${gap}"/>`)));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    let reference: Uint8Array | undefined;
    for (const route of ["map", "retained", "command"]) {
      rectangles.mock.resetCalls();
      const files = new Map([["/chart.xlsx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/chart.xlsx", input);
      const args = ["--headless", "--convert-to", "pdf", "/chart.xlsx"];
      let stderr = "";
      const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
      const result = route === "map" ? await runSofficeCli(args, files)
        : route === "retained" ? await runSofficeFileCli(args, { filesystem:fs, ...io })
        : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      const output = route === "map" ? files.get("/chart.pdf")! : await readFuseFile(fs, "/chart.pdf");
      assert.ok(PdfDocument.load(output).pageCount > 0);
      if (reference) assert.deepEqual(output, reference, `${route} agrees with Map output`);
      reference = output;
      const bars = rectangles.mock.calls.map(call => call.arguments[0]).filter(rect => rect.fill && (rect.fill.r !== rect.fill.g || rect.fill.g !== rect.fill.b) && rect.width !== 6);
      assert.equal(bars.length, 9);
      const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.000001, `${actual} != ${expected}`);
      for (let index = 0; index < bars.length; index++) {
        const bar = bars[index]!;
        close(bar.width, bars[0]!.width);
        close(bar.height / bars[0]!.height, [4, 3, 7, 5, 6, 7, 4, 5, 4][index]! / 4);
        if (index) close((bar.x - bars[index - 1]!.x - bar.width) / bar.width, (gap ?? 150) / 100);
      }
      const unchanged = bars.map(bar => ({ center: Math.round((bar.x + bar.width / 2) * 1e6), y: bar.y, height: bar.height, fill: bar.fill }));
      if (geometry) assert.deepEqual(unchanged, geometry);
      geometry = unchanged;
      assert.deepEqual(files.get("/chart.xlsx"), input);
      assert.deepEqual(await readFuseFile(fs, "/chart.xlsx"), input);
    }
    if (previous) assert.notDeepEqual(reference, previous, "changing the authored gap changes the PDF");
    previous = reference;
  }
});

for (const direction of ["col", "bar"]) for (const grouping of ["clustered", "stacked"]) it(`sizes multi-series ${direction} ${grouping} gaps relative to one bar`, async t => {
  const page = Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>;
  const rectangles = t.mock.method(page, "drawRect");
  const entries = readZipArchiveEntries(readFileSync(new URL("./fixtures/chart-built-in-style.xlsx", import.meta.url)));
  const path = "xl/charts/chart1.xml", xml = new TextDecoder().decode(entries.get(path));
  entries.set(path, new TextEncoder().encode(xml.replace('<barDir val="col"/>', `<barDir val="${direction}"/>`)
    .replace('<grouping val="clustered"/>', `<grouping val="${grouping}"/>`)));
  const files = new Map([["/chart.xlsx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/chart.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const fills = rectangles.mock.calls.map(call => call.arguments[0]);
  const swatches = fills.filter(rect => rect.width === 6 && rect.height === 6);
  const bars = fills.filter(rect => rect.fill && rect.width !== 6 && swatches.some(({ fill }) =>
    fill && rect.fill!.r === fill.r && rect.fill!.g === fill.g && rect.fill!.b === fill.b));
  assert.equal(bars.length, 12);
  const position = (bar: typeof bars[number]) => direction === "col" ? bar.x : bar.y;
  const width = (bar: typeof bars[number]) => direction === "col" ? bar.width : bar.height;
  const first = bars[0]!, nextCategory = bars[1]!, secondSeries = bars[6]!;
  const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.000001, `${actual} != ${expected}`);
  close(width(secondSeries), width(first));
  close(position(secondSeries) - position(first), grouping === "stacked" ? 0 : width(first));
  close((position(nextCategory) - position(secondSeries) - width(secondSeries)) / width(first), 1.5);
});

for (const gap of ["-1", "501", "NaN"]) it(`rejects invalid gapWidth ${gap} without replacing output`, async () => {
  const entries = readZipArchiveEntries(original), path = "xl/charts/chart1.xml";
  entries.set(path, new TextEncoder().encode(new TextDecoder().decode(entries.get(path)).replace('<c:gapWidth val="269"/>', `<c:gapWidth val="${gap}"/>`)));
  const sentinel = new TextEncoder().encode("QA destination sentinel");
  const files = new Map([["/chart.xlsx", createStoredZipArchive(Object.fromEntries(entries))], ["/chart.pdf", sentinel]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/chart.xlsx"], files);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("Invalid Calc bar chart gap width"), result.stderr);
  assert.deepEqual(files.get("/chart.pdf"), sentinel);
});
