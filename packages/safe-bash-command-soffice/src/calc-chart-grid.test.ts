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

it("omits ODS major gridlines when the axis has no major grid, preserving all other drawing", async t => {
  const page = Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>;
  const lines = t.mock.method(page, "drawLine"), paths = t.mock.method(page, "drawPath"), labels = t.mock.method(page, "drawText");
  let reference: unknown;
  for (const gridClass of ["major", "minor", undefined]) {
    const entries = readZipArchiveEntries(original), path = "Object 2/content.xml";
    const xml = new TextDecoder().decode(entries.get(path)!);
    const root = parseXml(xml);
    const grids = (node: typeof root): typeof root[] => [
      ...(node.localName === "grid" ? [node] : []), ...node.children.flatMap(grids)
    ];
    const grid = grids(root).find(node => node.attributes.some(attr => attr.localName === "class" && attr.value === "major"))!;
    assert.ok(grid);
    const element = `<${grid.name} ${grid.attributes.map(attr => `${attr.name}="${attr.value}"`).join(" ")}/>`;
    assert.ok(xml.includes(element));
    entries.set(path, new TextEncoder().encode(xml.replace(element, gridClass ? element.replace('chart:class="major"', `chart:class="${gridClass}"`) : "")));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const files = new Map([["/chart.ods", input]]);
    lines.mock.resetCalls(); paths.mock.resetCalls(); labels.mock.resetCalls();
    const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/chart.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const drawing = lines.mock.calls.map(call => call.arguments[0]);
    assert.equal(drawing.some(line => line.strokeWidth === 0.4), gridClass === "major");
    const vertical = drawing.find(line => line.strokeWidth === 0.5 && line.x1 === line.x2)!;
    assert.ok(vertical);
    const baseline = drawing.find(line => line.strokeWidth === 0.5 && line.y1 === vertical.y1 && line.y2 === vertical.y1 && line.x1 === vertical.x1 && line.x2 > line.x1);
    assert.ok(baseline, "category axis remains visible independently of major grids");
    assert.deepEqual(baseline.stroke, { r: 179 / 255, g: 179 / 255, b: 179 / 255 });
    const unchanged = {
      lines: drawing.filter(line => line.strokeWidth !== 0.4),
      paths: paths.mock.calls.filter(call => call.arguments[1]?.strokeWidth !== 0.4).map(call => call.arguments),
      labels: labels.mock.calls.map(call => call.arguments),
      pages: PdfDocument.load(files.get("/chart.pdf")!).pageCount
    };
    if (reference) assert.deepEqual(unchanged, reference);
    reference = unchanged;
    assert.deepEqual(files.get("/chart.ods"), input);
  }
});

it("preserves category axis color and hidden strokes without a major grid", async t => {
  const page = Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>;
  const lines = t.mock.method(page, "drawLine");
  for (const hidden of [false, true]) {
    const entries = readZipArchiveEntries(original), path = "Object 2/content.xml";
    let xml = new TextDecoder().decode(entries.get(path)!);
    const root = parseXml(xml);
    const styles = root.children.find(node => node.localName === "automatic-styles")!;
    const style = styles.children.find(node => node.attributes.some(attr => attr.localName === "name" && attr.value === "ch4"))!;
    const paint = style.children.find(node => node.localName === "graphic-properties")!;
    const element = `<${paint.name} ${paint.attributes.map(attr => `${attr.name}="${attr.value}"`).join(" ")}/>`;
    const start = xml.indexOf('<style:style style:name="ch4"'), end = xml.indexOf('</style:style>', start);
    assert.ok(start >= 0 && end > start && xml.slice(start, end).includes(element));
    xml = xml.slice(0, start) + xml.slice(start, end).replace(element,
      `<${paint.name} svg:stroke-color="#ff0000"${hidden ? ' draw:stroke="none"' : ""}/>`
    ) + xml.slice(end);
    const grid = '<chart:grid chart:style-name="ch6" chart:class="major"/>';
    assert.ok(xml.includes(grid));
    entries.set(path, new TextEncoder().encode(xml.replace(grid, "")));
    const files = new Map([["/chart.ods", createStoredZipArchive(Object.fromEntries(entries))]]);
    lines.mock.resetCalls();
    const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/chart.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const drawing = lines.mock.calls.map(call => call.arguments[0]);
    assert.equal(drawing.some(line => line.strokeWidth === 0.4), false);
    const baseline = drawing.filter(line => line.strokeWidth === 0.5 && line.y1 === line.y2 && line.x2 > line.x1);
    assert.equal(baseline.length, hidden ? 0 : 1);
    if (!hidden) assert.deepEqual(baseline[0]!.stroke, { r: 1, g: 0, b: 0 });
  }
});
