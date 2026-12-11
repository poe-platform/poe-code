import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

// LibreOffice WASM 2.7.2 renders this original deck as two columns totaling 15/35.
const original = new Uint8Array(readFileSync(new URL("./fixtures/chart-stacked-columns.pptx", import.meta.url)));
const encoder = new TextEncoder(), decoder = new TextDecoder();
function deck(values: readonly (readonly (number | null)[])[], grouping = "stacked", horizontal = false, bounds?: [number, number]) {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  let row = -1;
  function write(node: XmlElement): string {
    if (node.localName === "ser") row++;
    if (node.localName === "numCache") return `<c:numCache>${values[row]!.map((value, id) => value === null ? "" : `<c:pt idx="${id}"><c:v>${value}</c:v></c:pt>`).join("")}</c:numCache>`;
    if (node.localName === "grouping") return `<c:grouping val="${grouping}"/>`;
    if (node.localName === "barDir") return `<c:barDir val="${horizontal ? "bar" : "col"}"/>`;
    if (node.localName === "scaling" && bounds) return `<c:scaling><c:min val="${bounds[0]}"/><c:max val="${bounds[1]}"/></c:scaling>`;
    const attributes = node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("");
    return `<${node.name}${attributes}>${escapeXlsx(node.text)}${node.children.map(write).join("")}</${node.name}>`;
  }
  entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/chart.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/chart.pptx"]),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/chart.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["chart.pdf", "chart.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/chart.pdf"));
  } finally { await fs.destroy(); }
}
function rectangles(pdf: PdfDocument) {
  return pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor && path.fillColor.r !== path.fillColor.b).map(path => {
    const rectangle = path.segments.find(segment => segment.kind === "rect");
    assert.ok(rectangle);
    return { ...rectangle, color: path.fillColor };
  });
}
function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.002, `${actual} != ${expected}`);
}

it("renders the original stacked deck with total-scaled heights, colors, legends and category order", async () => {
  const pdf = await convert(original), bars = rectangles(pdf);
  assert.equal(bars.length, 6, "four segments and two legend swatches");
  const [a, b, firstLegend, c, d, secondLegend] = bars;
  near(a!.x, c!.x); near(b!.x, d!.x);
  near(a!.width, c!.width); near(b!.width, d!.width);
  near(c!.y, a!.y + a!.height); near(d!.y, b!.y + b!.height);
  near(b!.height / a!.height, 2); near(c!.height / a!.height, 0.5); near(d!.height / a!.height, 1.5);
  assert.ok(a!.x < b!.x);
  assert.deepEqual(a!.color, firstLegend!.color); assert.deepEqual(c!.color, secondLegend!.color);
  assert.notDeepEqual(a!.color, c!.color);
  const text = pdf.extractText().split("\n").map(line => line.trim());
  for (const label of ["A", "B", "First", "Second", "0", "10", "20", "30", "40"]) assert.ok(text.includes(label), label);
  assert.ok(text.indexOf("A") < text.indexOf("B"));
  // Top tick 40 must leave space above the taller 35-unit stack.
  const grid = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.strokeColor?.r === 0.8);
  const ys = grid.flatMap(path => path.segments.flatMap(segment => segment.kind === "move" || segment.kind === "line" ? [segment.y] : []));
  near((b!.height + d!.height) / (Math.max(...ys) - Math.min(...ys)), 35 / 40);
});

for (const horizontal of [false, true]) for (const values of [
  [[-10, 20], [-5, 15]], [[10, -20], [-5, 15]], [[-10, -20], [-5, -15]], [[0.1, 0], [0.2, -0.3]]
]) it(`stacks positive and negative values independently (${values}; horizontal: ${horizontal})`, async () => {
  const bars = rectangles(await convert(deck(values, "stacked", horizontal))), [a, b, , c, d] = bars;
  const start = (bar: typeof a) => horizontal ? bar!.x : bar!.y;
  const length = (bar: typeof a) => horizontal ? bar!.width : bar!.height;
  const category = (bar: typeof a) => horizontal ? bar!.y : bar!.x;
  const base = start(a) + (values[0]![0]! < 0 ? length(a) : 0);
  for (const [id, first, second] of [[0, a, c], [1, b, d]] as const) {
    const v1 = values[0]![id]!, v2 = values[1]![id]!;
    near(category(first), category(second));
    near(start(first) + (v1 < 0 ? length(first) : 0), base);
    const expected = base + (Math.sign(v1) === Math.sign(v2) ? Math.sign(v1) * length(first) : 0);
    near(start(second) + (v2 < 0 ? length(second) : 0), expected);
    if (v1 !== 0) near(length(second) / length(first), Math.abs(v2 / v1));
  }
});

it("keeps clustered series side by side at the shared baseline", async () => {
  const [a, b, , c, d] = rectangles(await convert(deck([[10, 20], [5, 15]], "clustered")));
  near(a!.y, c!.y); near(b!.y, d!.y);
  assert.ok(a!.x + a!.width <= c!.x + 0.001);
  assert.ok(b!.x + b!.width <= d!.x + 0.001);
  near(b!.height / a!.height, 2); near(c!.height / a!.height, 0.5);
});

it("uses category indices when an earlier series omits a point", async () => {
  const [b, , a2, b2] = rectangles(await convert(deck([[null, 20], [5, 15]])));
  near(b!.x, b2!.x); near(b2!.y, b!.y + b!.height); near(a2!.y, b!.y);
  assert.ok(a2!.x < b!.x);
});

it("clips both ends of stacked segments to the explicit axis range", async () => {
  const [a, b, , c, d] = rectangles(await convert(deck([[10, 20], [5, 15]], "stacked", false, [5, 25])));
  near(a!.height, c!.height); near(a!.height, d!.height);
  near(b!.height / a!.height, 3);
  near(c!.y, a!.y + a!.height); near(d!.y, b!.y + b!.height);
});

it("rejects overflowing stack totals without replacing the destination", async () => {
  const input = deck([[1e308, 20], [1e308, 15]]), previous = encoder.encode("previous PDF"), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/chart.pptx", input); await writeFuseFile(fs, "/chart.pdf", previous);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--convert-to", "pdf", "/chart.pptx"]), stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 1); assert.ok(stderr.includes("Invalid PPTX chart scale"), stderr);
    assert.deepEqual(await readFuseFile(fs, "/chart.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/chart.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["chart.pdf", "chart.pptx"]);
  } finally { await fs.destroy(); }
});
