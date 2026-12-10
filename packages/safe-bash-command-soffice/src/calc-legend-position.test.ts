import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/data/xlsx/tdf119138-missing-autotitledeleted.xlsx.
// SHA256: 5f933913bb9a6c5c9404b778dc0d8e2f78c3eeb07cfb20087b19ddd47908cca1.
const original = readFileSync(new URL("./fixtures/legend-position.xlsx", import.meta.url));

for (const [position, extent] of [
  ["r", 5400000], ["t", 5400000], ["l", 5400000], ["b", 5400000], ["tr", 5400000], ["default", 5400000],
  ["t", 1270000], ["b", 1270000]
] as const) it(`places the XLSX legend at ${position} through both APIs (width: ${extent})`, async t => {
  const entries = readZipArchiveEntries(original), encoder = new TextEncoder(), decoder = new TextDecoder();
  const drawing = decoder.decode(entries.get("xl/drawings/drawing1.xml")!);
  // Keep chart 1 at A10 with its original extent; other charts overlap and cross pages.
  entries.set("xl/drawings/drawing1.xml", encoder.encode((drawing.slice(0, drawing.indexOf("</oneCellAnchor>") + "</oneCellAnchor>".length) + "</wsDr>")
    .replace('cx="5400000"', `cx="${extent}"`)));
  const chart = decoder.decode(entries.get("xl/charts/chart1.xml")!);
  entries.set("xl/charts/chart1.xml", encoder.encode(chart.replace('<legendPos val="r"/>', position === "default" ? "" : `<legendPos val="${position}"/>`)));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const drawText = t.mock.method(PdfPage.prototype, "drawText"), drawRect = t.mock.method(PdfPage.prototype, "drawRect");
  const width = extent / 12700, height = 2700000 / 12700;
  let reference: Uint8Array | undefined;
  for (const route of ["buffered", "command"]) {
    drawText.mock.resetCalls(); drawRect.mock.resetCalls();
    const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const args = ["--convert-to", "pdf", "/input.xlsx"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "buffered" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    assert.equal(PdfDocument.load(output).getPage(0).evaluateDisplayList().images.length, 1);
    if (reference) assert.deepEqual(output, reference, "both APIs render the same chart");
    reference = output;
    const texts = drawText.mock.calls.filter(call => (call.this as PdfPage).width === width).map(call => call.arguments);
    const labels = texts.filter(([label]) => label.startsWith("Batch "));
    assert.deepEqual(labels.map(([label]) => label), ["Batch 1", "Batch 2"]);
    const categories = texts.filter(([label]) => ["2", "3", "4", "5", "6", "7"].includes(label));
    assert.deepEqual(categories.map(([label]) => label), ["2", "3", "4", "5", "6", "7"]);
    const rects = drawRect.mock.calls.filter(call => (call.this as PdfPage).width === width).map(call => call.arguments[0]);
    const bars = rects.filter(rect => rect.height > 6 && rect.fill && (rect.fill.r !== 1 || rect.fill.g !== 1 || rect.fill.b !== 1));
    assert.equal(bars.length, 12, "six values in each series remain visible");
    const swatches = rects.filter(rect => rect.width === 6 && rect.height === 6);
    assert.deepEqual(swatches.map(swatch => swatch.fill), [bars[0]!.fill, bars[6]!.fill], "swatches follow their series colors");
    for (const [label, options] of labels) {
      const x = options!.x!, y = options!.y!, labelWidth = measureStandard14TextWidth(label, "Helvetica", 8);
      assert.ok(x >= 0 && x + labelWidth <= width && y >= 0 && y + 8 <= height, `${label} fits inside the chart`);
      if (["r", "tr", "default"].includes(position)) assert.ok(bars.every(bar => bar.x + bar.width < x - 9), "right legend leaves room beside the plot");
      if (position === "l") assert.ok(bars.every(bar => bar.x > x + labelWidth), "left legend leaves room beside the plot");
      if (position === "t") assert.ok(bars.every(bar => bar.y + bar.height < y), "top legend sits above the plot");
      if (position === "b") assert.ok(categories.every(([, category]) => category!.y! > y + 8), "bottom legend leaves room below the category labels");
    }
    if (["t", "b"].includes(position) && extent === 5400000) {
      assert.equal(labels[0]![1]!.y, labels[1]![1]!.y, "top/bottom legend entries form a row");
      assert.ok(labels[0]![1]!.x! < labels[1]![1]!.x!);
    } else {
      assert.equal(labels[0]![1]!.x, labels[1]![1]!.x, "side legend entries form a column");
      assert.ok(labels[0]![1]!.y! > labels[1]![1]!.y!);
    }
  }
});
