import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = new Uint8Array(readFileSync(new URL("./fixtures/scatter-log10.pptx", import.meta.url)));
const linear = new Uint8Array(readFileSync(new URL("./fixtures/scatter-linear-wide.pptx", import.meta.url)));
const encoder = new TextEncoder(), decoder = new TextDecoder();

type Settings = { base?: string; min?: string; max?: string; unit?: string; values?: number[]; x?: boolean };
function deck({ base = "10", min = "1", max = "1000", unit, values, x = false }: Settings) {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement, parent = "", axis = ""): string {
    if (node.localName === "valAx") axis = node.children.find(child => child.localName === "axPos")!.attributes.find(a => a.name === "val")!.value;
    const selected = axis === (x ? "b" : "l");
    if (selected && parent === "valAx" && node.localName === "scaling")
      return `<c:scaling><c:logBase val="${escapeXlsx(base)}"/>${min === "auto" ? "" : `<c:min val="${escapeXlsx(min)}"/>`}${max === "auto" ? "" : `<c:max val="${escapeXlsx(max)}"/>`}</c:scaling>`;
    if (selected && node.localName === "majorUnit") return "";
    if (values && node.localName === (x ? "xVal" : "yVal"))
      return `<${node.name}><c:numLit>${values.map((value, index) => `<c:pt idx="${index}"><c:v>${value}</c:v></c:pt>`).join("")}</c:numLit></${node.name}>`;
    const major = selected && node.localName === "valAx" && unit !== undefined ? `<c:majorUnit val="${escapeXlsx(unit)}"/>` : "";
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName, axis)).join("")}${major}</${node.name}>`;
  }
  entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  return createStoredZipArchive(Object.fromEntries(entries));
}

// Supplied inputs were independently converted by LibreOffice WASM 24.8.8
// (@matbee/libreoffice-converter 2.7.2). Its log control has ticks 1,10,100,1000
// and equal decade spacing; the linear control retains additive ticks.
const cases: { name: string; input?: Uint8Array; settings?: Settings; ticks: number[]; fractions: number[]; x?: boolean }[] = [
  { name: "supplied base 10", input: original, ticks: [1, 10, 100, 1000], fractions: [0, 1 / 3, 2 / 3] },
  { name: "supplied linear control", input: linear, ticks: [1, 201, 401, 601, 801], fractions: [0, 9 / 999, 99 / 999] },
  { name: "base 2", settings: { base: "2", max: "8", values: [1, 2, 4] }, ticks: [1, 2, 4, 8], fractions: [0, 1 / 3, 2 / 3] },
  { name: "base 1000", settings: { base: "1000", max: "1000000", values: [1, 1000, 1000000] }, ticks: [1, 1000, 1000000], fractions: [0, 0.5, 1] },
  { name: "fractional values", settings: { min: "0.01", max: "10", values: [0.01, 0.1, 1] }, ticks: [0.01, 0.1, 1, 10], fractions: [0, 1 / 3, 2 / 3] },
  { name: "non-power bounds", settings: { min: "2", max: "200", values: [2, 20, 200] }, ticks: [10, 100], fractions: [0, 0.5, 1] },
  { name: "manual exponent interval", settings: { max: "10000", unit: "2" }, ticks: [1, 100, 10000], fractions: [0, 0.25, 0.5] },
  { name: "automatic positive bounds", settings: { min: "auto", max: "auto" }, ticks: [1, 10, 100], fractions: [0, 0.5, 1] },
  { name: "nonpositive values", settings: { values: [-1, 0, 100] }, ticks: [1, 10, 100, 1000], fractions: [2 / 3] },
  { name: "all nonpositive values", settings: { values: [-1, 0, -100] }, ticks: [1, 10, 100, 1000], fractions: [] },
  { name: "numeric x axis", settings: { x: true, values: [1, 10, 100] }, ticks: [1, 10, 100, 1000], fractions: [0, 1 / 3, 2 / 3], x: true },
  { name: "nonpositive x values", settings: { x: true, values: [-1, 0, 100] }, ticks: [1, 10, 100, 1000], fractions: [2 / 3], x: true }
];
for (const entry of cases) it(`renders logarithmic PPTX value axes: ${entry.name}`, async () => {
  const input = entry.input ?? deck(entry.settings!), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/deck.pptx", input);
  let stderr = "";
  try {
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/deck.pptx"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const bytes = await readFuseFile(fs, "/deck.pdf"), pdf = PdfDocument.load(bytes);
    const labels = pdf.extractText().split("\n").map(text => text.trim()).filter(Boolean).map(Number);
    assert.deepEqual(labels.sort((a, b) => a - b), [...entry.ticks, ...(entry.x ? [1, 10, 100, 1000] : [0, 2, 4, 6, 8, 10])].sort((a, b) => a - b));
    const display = pdf.getPage(0).evaluateDisplayList();
    const markers = display.paths.filter(path => path.fillColor && path.fillColor.b > path.fillColor.r)
      .flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
    assert.equal(markers.length, entry.fractions.length);
    const grid = display.paths.filter(path => path.strokeColor?.r === 0.8)
      .flatMap(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"));
    const coordinates = grid.map(point => entry.x ? point.x : point.y);
    const low = Math.min(...coordinates), high = Math.max(...coordinates);
    for (const [index, marker] of markers.entries()) {
      const center = entry.x ? marker.x + marker.width / 2 : marker.y + marker.height / 2;
      assert.ok(Math.abs((center - low) / (high - low) - entry.fractions[index]!) < 0.00001, `marker ${index}: ${center}`);
    }
    assert.ok(!decoder.decode(bytes).includes("NaN"));
    assert.ok(!decoder.decode(bytes).includes("Infinity"));
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
  } finally { await fs.destroy(); }
});

for (const settings of [
  { base: "0" }, { base: "1" }, { base: "1.5" }, { base: "1001" }, { base: "-10" }, { base: "NaN" }, { base: "Infinity" }, { base: "" },
  { min: "0" }, { min: "-1" }, { min: "NaN" }, { min: "" }, { max: "0" }, { max: "Infinity" }, { min: "1000" }, { min: "1001" },
  { unit: "0" }, { unit: "-1" }, { unit: "1e-300" }, { min: "1e-300", max: "1e300", base: "2", unit: "1" }
]) it(`rejects invalid logarithmic settings atomically: ${JSON.stringify(settings)}`, async () => {
  const input = deck(settings), fs = createMemoryFuseFileSystem(), previous = encoder.encode("previous PDF");
  await writeFuseFile(fs, "/deck.pptx", input); await writeFuseFile(fs, "/deck.pdf", previous);
  let stderr = "";
  try {
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("Invalid PPTX chart scale"), stderr);
    assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
  } finally { await fs.destroy(); }
});

for (const mode of ["budget", "cancel"] as const) it(`preserves logarithmic source and output on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encoder.encode("previous PDF");
  await writeFuseFile(fs, "/deck.pptx", original); await writeFuseFile(fs, "/deck.pdf", previous);
  const failure = new Error("cancel logarithmic export");
  const filesystem = new Proxy(fs, { get(target, key) {
    if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof target.publish>>) => {
      controller.abort(failure); return target.publish!(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? { maxOutputBytes: 10 } : {},
      stdout: { async write() {} }, stderr: { async write() {} }
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), original);
  } finally { await fs.destroy(); }
});
