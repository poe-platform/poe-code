import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = new Uint8Array(readFileSync(new URL("./fixtures/scatter-manual-layout.pptx", import.meta.url)));
const encoder = new TextEncoder(), decoder = new TextDecoder();
function deck(settings: Record<string, string> | undefined) {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement, parent = ""): string {
    if (node.localName === "manualLayout" && !settings) return "";
    if (node.localName === "defRPr") return `<a:defRPr sz="${settings?.size ?? "1800"}"><a:latin typeface="${settings?.font ?? "Arial"}"/></a:defRPr>`;
    const attributes = node.attributes.map(a => ` ${a.name}="${escapeXlsx(parent === "manualLayout" && a.name === "val" ? settings?.[node.localName] ?? a.value : a.value)}"`).join("");
    return `<${node.name}${attributes}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName)).join("")}</${node.name}>`;
  }
  entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  return createStoredZipArchive(Object.fromEntries(entries));
}

// LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2) reference
// rectangles in slide coordinates: base (115.2,129.572)..(417.543,273.543),
// shifted left 180, narrowed right 288. Differences below 0.06pt are rounding.
// Recorded WASM labels: 144pt -> 0/2/4/6/8, 72pt -> 0/3/6,
// 187.2pt -> all nine labels. Font variants also exercise measured bounds.
for (const { name, settings, bounds, yLabels } of [
  { name: "base", settings: {}, bounds: [115.2, 266.457, 417.543, 410.428], yLabels: [0, 2, 4, 6, 8] },
  { name: "short", settings: { h: ".25" }, bounds: [115.2, 338.4, 417.6, 410.4], yLabels: [0, 3, 6] },
  { name: "tall", settings: { h: ".65" }, bounds: [115.2, 223.2, 417.6, 410.4], yLabels: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
  { name: "small serif font", settings: { font: "Times New Roman", size: "1200" }, bounds: [115.2, 266.4, 417.6, 410.4], yLabels: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
  { name: "large Calibri font", settings: { font: "Calibri", size: "3600" }, bounds: [115.2, 266.4, 417.6, 410.4], yLabels: [0, 3, 6] },
  { name: "Arial at font boundary", settings: { h: String(184 / 288) }, bounds: [115.2, 226.4, 417.6, 410.4], yLabels: [0, 2, 4, 6, 8] },
  { name: "Calibri at font boundary", settings: { h: String(184 / 288), font: "Calibri" }, bounds: [115.2, 226.4, 417.6, 410.4], yLabels: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
  { name: "shift", settings: { x: "0.25" }, bounds: [180, 266.457, 482.343, 410.428], yLabels: [0, 2, 4, 6, 8] },
  { name: "narrow", settings: { w: "0.4" }, bounds: [115.2, 266.457, 288, 410.428], yLabels: [0, 2, 4, 6, 8] },
  { name: "edge extents", settings: { wMode: "edge", hMode: "edge", w: "0.8", h: "0.7" }, bounds: [115.2, 266.4, 417.6, 410.4], yLabels: [0, 2, 4, 6, 8] },
  // Supplied WASM controls have identical full-page pixel hashes to automatic.
  ...["0", "0.25"].map(value => ({ name: `factor ${value}`, settings: { xMode: "factor", yMode: "factor", x: value, y: value }, bounds: [108, 212.4, 493.2, 457.2], yLabels: [0, 1, 2, 3, 4, 5, 6, 7, 8] })),
  { name: "factor x only", settings: { xMode: "factor" }, bounds: [108, 212.4, 493.2, 457.2], yLabels: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
  { name: "factor y only", settings: { yMode: "factor" }, bounds: [108, 212.4, 493.2, 457.2], yLabels: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
  { name: "automatic", settings: undefined, bounds: [108, 212.4, 493.2, 457.2], yLabels: [0, 1, 2, 3, 4, 5, 6, 7, 8] }
]) it(`honors PPTX inner plot layout: ${name}`, async () => {
  const input = deck(settings), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/deck.pptx", input);
  let stderr = "";
  try {
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf"));
    const { paths, glyphs } = pdf.getPage(0).evaluateDisplayList();
    const grid = paths.filter(path => path.strokeColor?.r === 0.8)
      .flatMap(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"));
    const actual = [Math.min(...grid.map(p => p.x)), Math.min(...grid.map(p => p.y)), Math.max(...grid.map(p => p.x)), Math.max(...grid.map(p => p.y))];
    actual.forEach((value, i) => assert.ok(Math.abs(value - bounds[i]!) < 0.06, `${name} bound ${i}: ${value}, expected ${bounds[i]}`));
    const gridStarts = grid.filter(p => p.kind === "move");
    assert.equal(gridStarts.length, 15, "all nine Y and six X gridlines remain");
    gridStarts.slice(0, 9).forEach((p, i) => assert.ok(Math.abs(p.y - (actual[1]! + i / 8 * (actual[3]! - actual[1]!))) < 0.001));
    gridStarts.slice(9).forEach((p, i) => assert.ok(Math.abs(p.x - (actual[0]! + i / 5 * (actual[2]! - actual[0]!))) < 0.001));
    const ticks = paths.filter(p => p.strokeColor?.r === 0 && p.strokeColor.g === 0 && p.strokeColor.b === 0
      && p.segments.length === 2 && p.segments[0]?.kind === "move" && p.segments[1]?.kind === "line"
      && Math.abs(Math.hypot(p.segments[1].x - p.segments[0].x, p.segments[1].y - p.segments[0].y) - 1.5 * 72 / 25.4) < 0.001);
    assert.equal(ticks.length, 15, "all major tick marks remain");
    const markers = paths.filter(path => path.fillColor && path.fillColor.b > path.fillColor.r)
      .flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
    assert.equal(markers.length, 3);
    for (const [i, marker] of markers.entries()) {
      assert.ok(Math.abs((marker.x + marker.width / 2 - actual[0]!) / (actual[2]! - actual[0]!) - [0.1, 0.3, 0.8][i]!) < 0.00001);
      assert.ok(Math.abs((marker.y + marker.height / 2 - actual[1]!) / (actual[3]! - actual[1]!) - [0.25, 0.875, 0.5][i]!) < 0.00001);
    }
    const xBaseline = glyphs.at(-1)!.baselineY;
    const vertical = glyphs.filter(g => g.baselineY !== xBaseline);
    assert.deepEqual(vertical.map(g => Number(g.unicode)), yLabels);
    assert.equal(glyphs.filter(g => g.baselineY === xBaseline).map(g => g.unicode).join(""), "0246810");
    vertical.forEach((g, i) => {
      const size = Number(settings && "size" in settings ? settings.size : 1800) / 100;
      assert.ok(Math.abs(g.baselineY + size * 0.3 - (actual[1]! + yLabels[i]! / 8 * (actual[3]! - actual[1]!))) < 0.001);
      if (i) assert.ok(vertical[i - 1]!.bbox[3] <= g.bbox[1], "visible Y labels do not overlap");
    });
    if (name.startsWith("factor")) {
      await writeFuseFile(fs, "/automatic.pptx", deck(undefined));
      const automatic = await runSofficeFileCli(["--convert-to", "pdf", "/automatic.pptx"], {
        filesystem: fs, stdout: { async write() {} }, stderr: { async write() {} }
      });
      assert.equal(automatic.exitCode, 0);
      const expected = PdfDocument.load(await readFuseFile(fs, "/automatic.pdf"));
      assert.deepEqual(pdf.getPage(0).evaluateDisplayList(), expected.getPage(0).evaluateDisplayList());
      assert.equal(pdf.extractText(), expected.extractText());
    }
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), name.startsWith("factor") ? ["automatic.pdf", "automatic.pptx", "deck.pdf", "deck.pptx"] : ["deck.pdf", "deck.pptx"]);
  } finally { await fs.destroy(); }
});

for (const settings of [{ x: "NaN" }, { y: "Infinity" }, { w: "0" }, { h: "-1" }, { x: "" }, { xMode: "bad" }, { w: "1e308" }, { xMode: "factor", x: "NaN" }, { yMode: "factor", w: "Infinity" }])
  it(`rejects invalid manual plot layout atomically: ${JSON.stringify(settings)}`, async () => {
    const input = deck(settings), fs = createMemoryFuseFileSystem(), previous = encoder.encode("previous PDF");
    await writeFuseFile(fs, "/deck.pptx", input); await writeFuseFile(fs, "/deck.pdf", previous);
    let stderr = "";
    try {
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
        filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
      });
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("Invalid PPTX chart layout"), stderr);
      assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
      assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
    } finally { await fs.destroy(); }
  });

for (const mode of ["budget", "cancel"] as const) it(`preserves manual-layout source and output on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encoder.encode("previous PDF");
  await writeFuseFile(fs, "/deck.pptx", original); await writeFuseFile(fs, "/deck.pdf", previous);
  const failure = new Error("cancel manual-layout export");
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
