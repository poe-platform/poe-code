import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = new Uint8Array(readFileSync(new URL("./fixtures/scatter-manual-layout.pptx", import.meta.url)));
const encoder = new TextEncoder(), decoder = new TextDecoder();
function deck(settings: Record<string, string>, scale?: { min: string; max: string; step: string }) {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement, parent = ""): string {
    if (node.localName === "layoutTarget" && settings.layoutTarget === "default") return "";
    const attributes = node.attributes.map(a => ` ${a.name}="${escapeXlsx(parent === "manualLayout" && a.name === "val" ? settings[node.localName] ?? a.value : scale && parent === "scaling" && node.localName === "min" ? scale.min : scale && parent === "scaling" && node.localName === "max" ? scale.max : scale && node.localName === "majorUnit" ? scale.step : a.value)}"`).join("");
    return `<${node.name}${attributes}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName)).join("")}</${node.name}>`;
  }
  entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  return createStoredZipArchive(Object.fromEntries(entries));
}

// Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2)
// controls, in PDF coordinates. The ordinary outer rectangle is
// (115.2,266.4)..(417.6,410.4); the grid fits inside its visible axis labels.
const controls = [
  { name: "ordinary", settings: {}, bounds: [132.321, 293.783, 407.480, 400.252], y: [0, 2, 4, 6, 8], x: [0, 2, 4, 6, 8, 10], range: [0, 10, 0, 8], yLeft: 115.228 },
  { name: "wide", settings: {}, scale: {min: "0", max: "1000", step: "200"}, bounds: [152.334, 293.783, 397.474, 410.457], y: [0, 400, 800], x: [0, 200, 400, 600, 800, 1000], range: [0, 1000, 0, 1000], yLeft: 115.228 },
  { name: "decimal", settings: {}, scale: {min: "0", max: "1", step: "0.2"}, bounds: [147.345, 293.783, 412.498, 410.428], y: [0, 0.4, 0.8], x: [0, 0.2, 0.4, 0.6, 0.8, 1], range: [0, 1, 0, 1], yLeft: 115.228 },
  { name: "crossing inside", settings: {}, scale: {min: "-100", max: "100", step: "50"}, bounds: [133.228, 276.576, 402.491, 400.280], y: [-100, -50, 0, 50, 100], x: [-100, -50, 0, 50, 100], range: [-100, 100, -100, 100], yLeft: 224.759 },
  { name: "small", settings: {w: ".4", h: ".4"}, bounds: [132.321, 322.583, 277.937, 410.428], y: [0, 3, 6], x: [0, 2, 4, 6, 8, 10], range: [0, 10, 0, 8], yLeft: 115.228 },
  { name: "shifted", settings: {x: ".2", y: ".3", w: ".6"}, bounds: [175.521, 264.983, 407.480, 371.452], y: [0, 2, 4, 6, 8], x: [0, 2, 4, 6, 8, 10], range: [0, 10, 0, 8], yLeft: 158.428 }
];
for (const target of ["outer", "default"]) for (const control of controls)
  it(`measures ${target} plot bounds with ${control.name} axis labels`, async () => {
    const input = deck({layoutTarget: target, ...control.settings}, control.scale), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/deck.pptx", input);
    try {
      let stderr = "";
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
        filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decoder.decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf"));
      const display = pdf.getPage(0).evaluateDisplayList();
      const grid = display.paths.filter(path => path.strokeColor?.r === 0.8)
        .flatMap(path => path.segments.filter(s => s.kind === "move" || s.kind === "line"));
      const bounds = [Math.min(...grid.map(p => p.x)), Math.min(...grid.map(p => p.y)), Math.max(...grid.map(p => p.x)), Math.max(...grid.map(p => p.y))];
      bounds.forEach((v, i) => assert.ok(Math.abs(v - control.bounds[i]!) < 0.15, `bound ${i}: ${v} expected ${control.bounds[i]}`));
      const outerLeft = 72 + Number(control.settings.x ?? ".1") * 432;
      const outerRight = outerLeft + Number(control.settings.w ?? ".7") * 432;
      const outerTop = 468 - Number(control.settings.y ?? ".2") * 288;
      const outerBottom = outerTop - Number(control.settings.h ?? ".5") * 288;
      for (const glyph of display.glyphs) {
        assert.ok(glyph.bbox[0] >= outerLeft - 0.15 && glyph.bbox[2] <= outerRight + 0.15);
        assert.ok(glyph.bbox[1] >= outerBottom - 0.15 && glyph.bbox[3] <= outerTop + 0.15);
      }
      const xBaseline = display.glyphs.at(-1)!.baselineY;
      const xGlyphs = display.glyphs.filter(g => g.baselineY === xBaseline);
      const yGlyphs = display.glyphs.filter(g => g.baselineY !== xBaseline);
      const rows = new Map<number, typeof yGlyphs>();
      for (const glyph of yGlyphs) rows.set(glyph.baselineY, [...rows.get(glyph.baselineY) ?? [], glyph]);
      assert.deepEqual([...rows.values()].map(glyphs => Number(glyphs.map(g => g.unicode).join(""))), control.y);
      assert.ok(Math.abs(Math.min(...yGlyphs.map(g => g.matrix[4])) - control.yLeft) < 0.15);
      const [xLow, xHigh, yLow, yHigh] = control.range as [number, number, number, number];
      for (const [i, baseline] of [...rows.keys()].entries()) {
        const expected = control.bounds[1]! + (control.y[i]! - yLow) / (yHigh - yLow) * (control.bounds[3]! - control.bounds[1]!) - 6.4;
        assert.ok(Math.abs(baseline - expected) < 0.15, `Y label ${control.y[i]} baseline: ${baseline}, expected ${expected}`);
      }
      // X labels remain complete, centered at their data coordinates, even when
      // the vertical axis crosses inside the plot or Y labels skip endpoints.
      let offset = 0;
      for (const value of control.x) {
        const glyphs = xGlyphs.slice(offset, offset + String(value).length);
        assert.equal(glyphs.map(g => g.unicode).join(""), String(value));
        const first = glyphs[0]!, last = glyphs.at(-1)!;
        const center = (first.matrix[4] + last.matrix[4] + last.advanceWidth) / 2;
        const expected = control.bounds[0]! + (value - xLow) / (xHigh - xLow) * (control.bounds[2]! - control.bounds[0]!);
        assert.ok(Math.abs(center - expected) < 0.15);
        offset += glyphs.length;
      }
      assert.equal(offset, xGlyphs.length);
      const crossing = control.bounds[1]! + (Math.max(yLow, Math.min(yHigh, 0)) - yLow) / (yHigh - yLow) * (control.bounds[3]! - control.bounds[1]!);
      assert.ok(Math.abs(xBaseline - (crossing - 23.585)) < 0.15);
      const markers = display.paths.filter(p => p.fillColor && p.fillColor.b > p.fillColor.r)
        .flatMap(p => p.segments.filter(s => s.kind === "rect"));
      assert.equal(markers.length, 3);
      markers.forEach((m, i) => {
        assert.ok(Math.abs((m.x + m.width / 2 - bounds[0]!) / (bounds[2]! - bounds[0]!) - ([1,3,8][i]! - xLow) / (xHigh - xLow)) < 0.00001);
        assert.ok(Math.abs((m.y + m.height / 2 - bounds[1]!) / (bounds[3]! - bounds[1]!) - ([2,7,4][i]! - yLow) / (yHigh - yLow)) < 0.00001);
      });
      assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    } finally { await fs.destroy(); }
  });

for (const settings of [{w: "0"}, {h: "-1"}, {x: "NaN"}, {w: "0.01"}])
  it(`rejects invalid outer bounds atomically: ${JSON.stringify(settings)}`, async () => {
    const fs = createMemoryFuseFileSystem(), input = deck({layoutTarget: "outer", ...settings});
    const previous = encoder.encode("previous PDF");
    await writeFuseFile(fs, "/deck.pptx", input);
    await writeFuseFile(fs, "/deck.pdf", previous);
    try {
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
        filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 1);
      assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
      assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    } finally { await fs.destroy(); }
  });

for (const mode of ["budget", "cancel"] as const) it(`preserves outer-layout input and output on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = deck({layoutTarget: "outer"}), previous = encoder.encode("previous PDF");
  await writeFuseFile(fs, "/deck.pptx", input); await writeFuseFile(fs, "/deck.pdf", previous);
  const failure = new Error("cancel outer-layout export");
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof target.publish>>) => {
      controller.abort(failure); return target.publish!(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
  } finally { await fs.destroy(); }
});
