import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = readFileSync(new URL("./fixtures/presentation-chart.pptx", import.meta.url));
const encoder = new TextEncoder(), decoder = new TextDecoder();

function deck(min?: string, max?: string, unit?: string, values = [10, 20]) {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement, parent = ""): string {
    if (parent === "valAx" && node.localName === "scaling") return `<c:scaling>${min === undefined ? "" : `<c:min val="${min}"/>`}${max === undefined ? "" : `<c:max val="${max}"/>`}</c:scaling>`;
    if (node.localName === "numCache") return `<c:numCache>${values.map((value, index) => `<c:pt idx="${index}"><c:v>${value}</c:v></c:pt>`).join("")}</c:numCache>`;
    const attributes = node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("");
    const major = node.localName === "valAx" && unit !== undefined ? `<c:majorUnit val="${unit}"/>` : "";
    return `<${node.name}${attributes}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName)).join("")}${major}</${node.name}>`;
  }
  entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  return createStoredZipArchive(Object.fromEntries(entries));
}

// The generated deck's 0..100 / 20 variant was independently converted with
// LibreOffice WASM (@matbee/libreoffice-converter 2.7.2): ticks 0,20,...,100;
// values 10 and 20 occupy one tenth and one fifth of the plot height.
for (const { name, min, max, unit, values, ticks, fractions, baseline } of [
  { name: "explicit range and interval", min: "0", max: "100", unit: "20", ticks: [0, 20, 40, 60, 80, 100], fractions: [0.1, 0.2], baseline: 0 },
  { name: "omitted settings", ticks: [0, 5, 10, 15, 20, 25], fractions: [0.4, 0.8], baseline: 0 },
  { name: "omitted interval", min: "0", max: "100", ticks: [0, 20, 40, 60, 80, 100], fractions: [0.1, 0.2], baseline: 0 },
  { name: "omitted maximum", min: "0", unit: "20", ticks: [0, 20, 40], fractions: [0.25, 0.5], baseline: 0 },
  { name: "omitted minimum", max: "100", unit: "20", ticks: [0, 20, 40, 60, 80, 100], fractions: [0.1, 0.2], baseline: 0 },
  { name: "negative minimum and value", min: "-20", max: "100", unit: "20", values: [-10, 20], ticks: [-20, 0, 20, 40, 60, 80, 100], fractions: [1 / 12, 1 / 6], baseline: 1 / 6 },
  { name: "non-aligned maximum", min: "0", max: "95", unit: "20", ticks: [0, 20, 40, 60, 80], fractions: [10 / 95, 20 / 95], baseline: 0 },
  { name: "positive minimum and clipped values", min: "5", max: "15", unit: "2", ticks: [5, 7, 9, 11, 13, 15], fractions: [0.5, 1], baseline: 0 },
  { name: "clipped negative value", min: "-5", max: "15", unit: "5", values: [-10, 20], ticks: [-5, 0, 5, 10, 15], fractions: [0.25, 0.75], baseline: 0.25 },
  { name: "fractional interval", min: "0", max: "0.3", unit: "0.1", values: [0.1, 0.2], ticks: [0, 0.1, 0.2, 0.3], fractions: [1 / 3, 2 / 3], baseline: 0 },
]) it(`renders PPTX chart axis with ${name}`, async () => {
  const input = deck(min, max, unit, values), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/deck.pptx", input);
  let stderr = "";
  try {
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/deck.pptx"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf"));
    assert.deepEqual(pdf.extractText().split("\n").map(text => text.trim()).filter(text => text !== "" && Number.isFinite(Number(text))).map(Number).sort((a, b) => a - b), ticks);
    const bars = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor && path.fillColor.b > path.fillColor.r);
    assert.equal(bars.length, 2);
    // Frame (72,180,432,216); title and tick labels leave a 136.8pt plot,
    // with its bottom at 212.4pt in PDF coordinates.
    for (const [index, bar] of bars.entries()) {
      const rectangle = bar.segments.find(segment => segment.kind === "rect");
      assert.ok(rectangle);
      assert.ok(Math.abs(rectangle.height / 136.8 - fractions[index]!) < 0.00001, `bar ${index}: ${rectangle.height}`);
      const expectedY = 212.4 + 136.8 * (baseline - ((values?.[index] ?? 10) < 0 ? fractions[index]! : 0));
      assert.ok(Math.abs(rectangle.y - expectedY) < 0.001, `bar ${index}: baseline ${rectangle.y}, expected ${expectedY}`);
    }
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
  } finally { await fs.destroy(); }
});

for (const [min, max, unit] of [
  ["100", "0", "20"], ["20", "20", "5"], ["NaN", "100", "20"], ["0", "Infinity", "20"],
  ["", "100", "20"], ["0", "bad", "20"], ["0", "100", "0"], ["0", "100", "-20"],
  ["0", "100", "NaN"], ["0", "100", "1e-300"], ["-1e308", "1e308", "20"]
]) it(`fails atomically for invalid PPTX axis ${min}/${max}/${unit}`, async () => {
  const input = deck(min, max, unit), fs = createMemoryFuseFileSystem(), previous = encoder.encode("previous PDF");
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
