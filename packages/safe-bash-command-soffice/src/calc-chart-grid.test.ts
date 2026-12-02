import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// Pinned LibreOffice percent_stacked_line_chart_lines_and_points.ods fixture.
const original = readFileSync(new URL("./fixtures/percent-stacked-line-chart.ods", import.meta.url));

it("defaults ODS major grids to black and preserves explicit colors, series and values", async t => {
  const page = Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>;
  const lines = t.mock.method(page, "drawLine"), paths = t.mock.method(page, "drawPath"), labels = t.mock.method(page, "drawText");
  let reference: { lines: unknown; paths: unknown; labels: unknown } | undefined;
  let grayPdf: Uint8Array | undefined;
  let blackPdf: Uint8Array | undefined;
  for (const color of ["#b3b3b3", "#ff0000", "#000000", undefined]) {
    const entries = readZipArchiveEntries(original), path = "Object 2/content.xml";
    const xml = new TextDecoder().decode(entries.get(path)!);
    const styles = parseXml(xml).children.find(node => node.localName === "automatic-styles")!;
    const style = styles.children.find(node => node.attributes.some(attr => attr.localName === "name" && attr.value === "ch6"))!;
    const paint = style.children.find(node => node.localName === "graphic-properties")!;
    const stroke = paint.attributes.find(attr => attr.localName === "stroke-color")!;
    assert.equal(stroke.value, "#b3b3b3");
    const start = xml.indexOf('<style:style style:name="ch6"'), end = xml.indexOf('</style:style>', start);
    assert.ok(start >= 0 && end > start);
    entries.set(path, new TextEncoder().encode(xml.slice(0, start) + xml.slice(start, end).replace(
      `${stroke.name}="${stroke.value}"`, color ? `${stroke.name}="${color}"` : ""
    ) + xml.slice(end)));
    const files = new Map([["/chart.ods", createStoredZipArchive(Object.fromEntries(entries))]]);
    lines.mock.resetCalls(); paths.mock.resetCalls(); labels.mock.resetCalls();
    const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/chart.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const grid = lines.mock.calls.map(call => call.arguments[0]).filter(line => line.strokeWidth === 0.4);
    assert.ok(grid.length > 0);
    const expected = color === "#ff0000" ? { r: 1, g: 0, b: 0 } : color === "#b3b3b3" ? { r: 179 / 255, g: 179 / 255, b: 179 / 255 } : { r: 0, g: 0, b: 0 };
    for (const line of grid) assert.deepEqual(line.stroke, expected);
    const unchanged = {
      lines: lines.mock.calls.map(call => { const { stroke, ...line } = call.arguments[0]; return line.strokeWidth === 0.4 ? line : { ...line, stroke }; }),
      paths: paths.mock.calls.filter(call => call.arguments[1]?.strokeWidth !== 0.4).map(call => call.arguments),
      labels: labels.mock.calls.map(call => call.arguments)
    };
    if (reference) assert.deepEqual(unchanged, reference, "only grid color changes");
    reference = unchanged;
    const pdf = files.get("/chart.pdf")!;
    if (grayPdf) assert.notDeepEqual(pdf, grayPdf);
    else grayPdf = pdf;
    if (color === "#000000") blackPdf = pdf;
    if (color === undefined) assert.deepEqual(pdf, blackPdf, "omitted color renders identically to explicit black");
  }
});
