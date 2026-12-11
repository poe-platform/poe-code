import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = readFileSync(new URL("./fixtures/chart-scatter.pptx", import.meta.url));
const encoder = new TextEncoder(), decoder = new TextDecoder();

async function convert({ height = 288, width = 432, size = 18, automaticBounds = false, mixed = false,
  unit, xMaximum = 10, automaticX = false }: {
  height?: number; width?: number; size?: number; automaticBounds?: boolean; mixed?: boolean;
  unit?: number; xMaximum?: number; automaticX?: boolean;
} = {}) {
  const entries = readZipArchiveEntries(original);
  function write(node: XmlElement, parent = "", axis = ""): string {
    if (node.localName === "legend") return "";
    if (node.localName === "valAx") axis = node.children.find(child => child.localName === "axPos")!.attributes.find(a => a.name === "val")!.value;
    if (node.localName === "scaling" && parent === "valAx")
      return `<c:scaling>${axis === "l" && automaticBounds ? "" : `<c:min val="0"/><c:max val="${axis === "b" ? xMaximum : 8}"/>`}</c:scaling>`;
    if (node.localName === "yVal" && mixed)
      return `<c:yVal><c:numLit>${[-3, 7, 2].map((value, i) => `<c:pt idx="${i}"><c:v>${value}</c:v></c:pt>`).join("")}</c:numLit></c:yVal>`;
    if (node.localName === "defRPr") return `<a:defRPr sz="${size * 100}"><a:latin typeface="Arial"/></a:defRPr>`;
    if (node.localName === "ext" && parent === "xfrm") return `<a:ext cx="${width * 12700}" cy="${height * 12700}"/>`;
    const major = node.localName === "valAx" ? axis === "b" && !automaticX ? '<c:majorUnit val="2"/>'
      : axis === "l" && unit !== undefined ? `<c:majorUnit val="${unit}"/>` : "" : "";
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName, axis)).join("")}${major}</${node.name}>`;
  }
  for (const path of ["ppt/charts/chart1.xml", "ppt/slides/slide1.xml"])
    entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  const input = createStoredZipArchive(Object.fromEntries(entries)), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/deck.pptx", input);
    let stderr = "";
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/deck.pptx"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const display = PdfDocument.load(await readFuseFile(fs, "/deck.pdf")).getPage(0).evaluateDisplayList();
    const grid = display.paths.filter(path => path.strokeColor?.r === 0.8);
    const ticks = (across: boolean) => grid.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && (across ? start.x === end.x : start.y === end.y);
    }).map(path => {
      const start = path.segments[0]!;
      assert.equal(start.kind, "move");
      return across ? start.x : start.y;
    }).sort((a, b) => a - b);
    const xPositions = ticks(true), yPositions = ticks(false);
    // Mixed data puts the horizontal axis inside the plot, so identify the last
    // baseline (all X labels share it) instead of relying on its height.
    const xBaseline = display.glyphs.at(-1)!.matrix[5];
    const xGlyphs = display.glyphs.filter(glyph => glyph.matrix[5] === xBaseline);
    const yGlyphs = display.glyphs.filter(glyph => glyph.matrix[5] !== xBaseline);
    const yLabels = yPositions.map(y => yGlyphs.filter(glyph => Math.abs(glyph.matrix[5] - (y - size * 0.3)) < 0.001));
    const xLabels = xPositions.map(x => xGlyphs.filter(glyph => {
      const center = glyph.matrix[4] + glyph.advanceWidth / 2;
      return xPositions.every(other => Math.abs(center - x) <= Math.abs(center - other));
    }));
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
    return { y: yLabels.map(glyphs => Number(glyphs.map(glyph => glyph.unicode).join(""))),
      x: xLabels.map(glyphs => Number(glyphs.map(glyph => glyph.unicode).join(""))), yPositions, xLabels };
  } finally { await fs.destroy(); }
}

// Recreate the four supplied scatter controls, independently converted with
// LibreOffice WASM (@matbee/libreoffice-converter 2.7.2).
for (const [name, options, expected] of [
  ["fixed 0..8", {}, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
  ["authored unit", { unit: 1 }, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
  ["automatic small bounds", { automaticBounds: true }, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
  ["automatic mixed bounds", { automaticBounds: true, mixed: true }, [-4, -2, 0, 2, 4, 6, 8]],
  ["short axis", { height: 144 }, [0, 2, 4, 6, 8]],
  ["large font", { size: 36 }, [0, 2, 4, 6, 8]],
  ["tiny font remains bounded", { size: 0.1 }, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
  ["authored unit on short axis", { height: 144, unit: 1 }, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
] as const) it(`sizes automatic PPTX numeric ticks: ${name}`, async () => {
  const result = await convert(options);
  assert.deepEqual(result.y, expected);
  assert.deepEqual(result.x, [0, 2, 4, 6, 8, 10], "authored X unit remains authoritative");
  if (!("unit" in options)) for (let i = 1; i < result.yPositions.length; i++)
    assert.ok(result.yPositions[i]! - result.yPositions[i - 1]! >= ("size" in options ? options.size : 18), "vertical labels do not overlap");
});

for (const [name, options, expected] of [
  ["wide", { width: 864 }, [0, 10000000, 20000000, 30000000, 40000000, 50000000, 60000000, 70000000, 80000000]],
  ["normal", {}, [0, 20000000, 40000000, 60000000, 80000000]],
  ["narrow", { width: 216 }, [0, 50000000]],
  ["large font", { size: 36 }, [0, 50000000]],
] as const) it(`fits long numeric labels on a ${name} horizontal axis`, async () => {
  const result = await convert({ ...options, xMaximum: 80000000, automaticX: true });
  assert.deepEqual(result.x, expected);
  for (let i = 1; i < result.xLabels.length; i++) {
    const previous = result.xLabels[i - 1]!.at(-1)!, next = result.xLabels[i]![0]!;
    assert.ok(previous.matrix[4] + previous.advanceWidth <= next.matrix[4], "horizontal labels do not overlap");
  }
});
