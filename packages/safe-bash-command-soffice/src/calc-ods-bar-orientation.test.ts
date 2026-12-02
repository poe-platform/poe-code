import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573:
// chart2/qa/extras/chart2dump/data/percent_stacked_bar_chart.ods
const original = readFileSync(new URL("./fixtures/percent-stacked-bar-chart.ods", import.meta.url));
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.001, `${actual} != ${expected}`);

for (const horizontal of [true, false]) it(`renders ODS percentage stacks with horizontal=${horizontal}`, async t => {
  const entries = readZipArchiveEntries(original), path = "Object 1/content.xml";
  const xml = new TextDecoder().decode(entries.get(path)!);
  const styles = parseXml(xml).children.find(node => node.localName === "automatic-styles")!;
  const properties = styles.children.flatMap(node => node.children).find(node =>
    node.localName === "chart-properties" && node.attributes.some(attr => attr.localName === "vertical"))!;
  const orientation = properties.attributes.find(attr => attr.localName === "vertical")!;
  assert.equal(orientation.value, "true");
  if (!horizontal) entries.set(path, new TextEncoder().encode(xml.replace(`${orientation.name}="true"`, `${orientation.name}="false"`)));
  const input = horizontal ? original : createStoredZipArchive(Object.fromEntries(entries));
  const snapshot = Uint8Array.from(input), files = new Map([["/chart.ods", input]]);
  const page = Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>;
  const rectangles = t.mock.method(page, "drawRect"), texts = t.mock.method(page, "drawText"), lines = t.mock.method(page, "drawLine");
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/chart.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const fills = rectangles.mock.calls.map(call => call.arguments[0]);
  const swatches = fills.filter(rect => rect.width === 6 && rect.height === 6);
  const bars = fills.filter(rect => rect.fill && rect.width !== 6 && swatches.some(({ fill }) =>
    fill && rect.fill!.r === fill.r && rect.fill!.g === fill.g && rect.fill!.b === fill.b));
  assert.equal(bars.length, 6, "two solid series; the other two retain bitmap fills");
  const labels = texts.mock.calls.map(call => call.arguments);
  const zero = labels.find(([label]) => label === "0.00%")![1]!;
  const hundred = labels.find(([label]) => label === "100.00%")![1]!;
  if (horizontal) { close(zero.y!, hundred.y!); assert.ok(hundred.x! > zero.x!); }
  else { assert.ok(hundred.y! > zero.y!); }
  const grid = lines.mock.calls.map(call => call.arguments[0]).filter(line => line.strokeWidth === 0.4);
  assert.equal(grid.length, 6);
  for (const line of grid) close(horizontal ? line.x1 : line.y1, horizontal ? line.x2 : line.y2);
  for (let category = 0; category < 3; category++) {
    const first = bars[category]!, third = bars[3 + category]!;
    const total = horizontal ? grid[5]!.x1 - grid[0]!.x1 : grid[5]!.y1 - grid[0]!.y1;
    const firstValues = [4399120, 8098380, 4799040], secondValues = [3149650, 4499500, 5399400];
    const thirdValues = [1599800, 4399450, 3199600], totals = [11653420, 22007030, 20912590];
    close((horizontal ? first.width : first.height) / total, firstValues[category]! / totals[category]!);
    close((horizontal ? third.width : third.height) / total, thirdValues[category]! / totals[category]!);
    close(horizontal ? first.y : first.x, horizontal ? third.y : third.x);
    close((horizontal ? third.x - first.x : third.y - first.y) / total,
      (firstValues[category]! + secondValues[category]!) / totals[category]!);
    const label = labels.find(([label, options]) => label === `${category + 1}. quarter` && options!.size === 8)![1]!;
    if (horizontal) { assert.ok(label.x! < first.x); close(label.y! + 3, first.y + first.height / 2); }
    else { assert.ok(label.y! < first.y); }
  }
  const pdf = PdfDocument.load(files.get("/chart.pdf")!);
  assert.equal(pdf.pageCount, 2);
  assert.ok(pdf.extractText().includes("4,399,120 Ft"), "worksheet values remain intact");
  const quarter = labels.find(([label]) => label === "Quarter")![1]!;
  const income = labels.find(([label]) => label === "Income (%)")![1]!;
  close(quarter.rotateRadians!, Math.PI / 2);
  close(income.rotateRadians!, 0);
  const sentinel = new TextEncoder().encode("existing destination");
  files.set("/chart.pdf", sentinel);
  const sync = runSofficeCliSync(["--convert-to", "pdf", "/chart.ods"], files);
  assert.equal(sync.exitCode, 1);
  assert.deepEqual(files.get("/chart.pdf"), sentinel);
  assert.deepEqual(Uint8Array.from(input), snapshot);
});
