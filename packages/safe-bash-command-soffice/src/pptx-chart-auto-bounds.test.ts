import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = new Uint8Array(readFileSync(new URL("./fixtures/scatter-auto-y-offset-step1.pptx", import.meta.url)));
const encoder = new TextEncoder(), decoder = new TextDecoder();
type Settings = { values: number[]; min?: number; max?: number; unit?: number; x?: boolean };

function deck({ values, min, max, unit = 1, x = false }: Settings) {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement, parent = "", axis = ""): string {
    if (node.localName === "valAx") axis = node.children.find(child => child.localName === "axPos")!.attributes.find(a => a.name === "val")!.value;
    if (parent === "valAx" && node.localName === "scaling") {
      const low = axis === (x ? "b" : "l") ? min : 0, high = axis === (x ? "b" : "l") ? max : 10;
      return `<c:scaling>${low === undefined ? "" : `<c:min val="${low}"/>`}${high === undefined ? "" : `<c:max val="${high}"/>`}</c:scaling>`;
    }
    if (node.localName === "majorUnit") return `<c:majorUnit val="${axis === (x ? "b" : "l") ? unit : 2}"/>`;
    if (node.localName === "xVal" || node.localName === "yVal") {
      const data = node.localName === (x ? "xVal" : "yVal") ? values : [1, 3, 8];
      return `<${node.name}><c:numLit>${data.map((value, index) => `<c:pt idx="${index}"><c:v>${value}</c:v></c:pt>`).join("")}</c:numLit></${node.name}>`;
    }
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName, axis)).join("")}</${node.name}>`;
  }
  entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  return createStoredZipArchive(Object.fromEntries(entries));
}

// The supplied offset fixture was independently converted with LibreOffice WASM
// 24.8.8 (@matbee/libreoffice-converter 2.7.2): Y ticks 99..108, points at
// 3/9, 8/9 and 5/9 of the plot height. Fixed steps isolate bounds from automatic
// increment selection. Controls follow ScaleAutomatism's linear bounds policy.
const cases: { name: string; settings: Settings; low: number; high: number; original?: boolean }[] = [
  { name: "supplied positive offset", original: true, settings: { values: [102, 107, 104] }, low: 99, high: 108 },
  { name: "negative offset", settings: { values: [-102, -107, -104] }, low: -108, high: -99 },
  { name: "broad positive", settings: { values: [2, 7, 4] }, low: 0, high: 8 },
  { name: "broad negative", settings: { values: [-2, -8, -4] }, low: -9, high: 0 },
  { name: "mixed signs", settings: { values: [-3, 7, 4], unit: 2 }, low: -4, high: 8 },
  { name: "near upper border", settings: { values: [2, 7.9, 4], unit: 2 }, low: 0, high: 10 },
  { name: "near lower border", settings: { values: [-7.9, -2, -4], unit: 2 }, low: -10, high: 0 },
  { name: "equal positive", settings: { values: [4, 4, 4] }, low: 0, high: 5 },
  { name: "equal negative", settings: { values: [-4, -4, -4] }, low: -5, high: 0 },
  { name: "all zero", settings: { values: [0, 0, 0] }, low: 0, high: 1 },
  { name: "fixed bounds", settings: { values: [102, 107, 104], min: 100, max: 110 }, low: 100, high: 110 },
  { name: "fixed minimum", settings: { values: [102, 107, 104], min: 100 }, low: 100, high: 108 },
  { name: "fixed maximum", settings: { values: [102, 107, 104], max: 110 }, low: 98, high: 110 },
  { name: "negative fixed minimum", settings: { values: [-102, -107, -104], min: -110 }, low: -110, high: -98 },
  { name: "negative fixed maximum", settings: { values: [-102, -107, -104], max: -100 }, low: -108, high: -100 },
  { name: "minimum at equal data", settings: { values: [4, 4, 4], min: 4 }, low: 4, high: 8 },
  { name: "maximum at equal data", settings: { values: [-4, -4, -4], max: -4 }, low: -8, high: -4 },
  { name: "minimum above data", settings: { values: [2, 3, 4], min: 5 }, low: 5, high: 10 },
  { name: "maximum below data", settings: { values: [-2, -3, -4], max: -5 }, low: -10, high: -5 },
  { name: "fractional fixed minimum", settings: { values: [102, 107, 104], min: 100.5, unit: 2 }, low: 100.5, high: 108.5 },
  { name: "numeric X offset", settings: { values: [102, 107, 104], x: true }, low: 101, high: 108 },
  { name: "negative X offset", settings: { values: [-102, -107, -104], x: true }, low: -108, high: -101 }
];
for (const entry of cases) it(`uses data-driven PPTX value bounds: ${entry.name}`, async () => {
  const input = entry.original ? original : deck(entry.settings), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/deck.pptx", input);
  let stderr = "";
  try {
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/deck.pptx"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf"));
    const ticks = Array.from({ length: Math.round((entry.high - entry.low) / (entry.settings.unit ?? 1)) + 1 }, (_, index) => entry.low + index * (entry.settings.unit ?? 1));
    assert.deepEqual(pdf.extractText().split("\n").map(text => text.trim()).filter(Boolean).map(Number).sort((a, b) => a - b),
      [...ticks, 0, 2, 4, 6, 8, 10].sort((a, b) => a - b));
    const display = pdf.getPage(0).evaluateDisplayList();
    const markers = display.paths.filter(path => path.fillColor && path.fillColor.b > path.fillColor.r)
      .flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
    const grid = display.paths.filter(path => path.strokeColor?.r === 0.8)
      .flatMap(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"));
    const coordinates = grid.map(point => entry.settings.x ? point.x : point.y);
    const low = Math.min(...coordinates), high = Math.max(...coordinates);
    // Display lists retain paths outside the plot's PDF clipping rectangle.
    assert.equal(markers.length, entry.settings.values.length);
    for (const [index, marker] of markers.entries()) {
      const center = entry.settings.x ? marker.x + marker.width / 2 : marker.y + marker.height / 2;
      assert.ok(Math.abs((center - low) / (high - low) - (entry.settings.values[index]! - entry.low) / (entry.high - entry.low)) < 0.00001);
    }
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
  } finally { await fs.destroy(); }
});
