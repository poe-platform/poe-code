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
function deck(settings: Record<string, string>, wide = false) {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement, parent = ""): string {
    if (node.localName === "layoutTarget" && settings.layoutTarget === "default") return "";
    const attributes = node.attributes.map(a => ` ${a.name}="${escapeXlsx(parent === "manualLayout" && a.name === "val" ? settings[node.localName] ?? a.value : wide && parent === "scaling" && node.localName === "max" ? "1000" : wide && node.localName === "majorUnit" ? "200" : a.value)}"`).join("");
    return `<${node.name}${attributes}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName)).join("")}</${node.name}>`;
  }
  entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  return createStoredZipArchive(Object.fromEntries(entries));
}

// Recorded LibreOffice WASM reference, in PDF coordinates. Bounds include
// label boxes; the authored rectangle itself is (115.2,266.4)..(417.6,410.4).
for (const target of ["outer", "default"]) for (const wide of [false, true])
  it(`measures ${target} plot bounds with ${wide ? "wide" : "ordinary"} axis labels`, async () => {
    const input = deck({layoutTarget: target}, wide), fs = createMemoryFuseFileSystem();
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
      // The wide control adds three 10.008pt digits on Y and one half-label
      // (10.008pt) at the X endpoint; these are independent font metrics.
      const expected = wide ? [162.35, 293.783, 397.47, 400.252] : [132.321, 293.783, 407.480, 400.252];
      bounds.forEach((v, i) => assert.ok(Math.abs(v - expected[i]!) < 0.15, `bound ${i}: ${v} expected ${expected[i]}`));
      // Label boxes stay inside the authored outer bounds, including endpoints.
      for (const glyph of display.glyphs) {
        assert.ok(glyph.bbox[0] >= 115.05 && glyph.bbox[2] <= 417.75);
        assert.ok(glyph.bbox[1] >= 266.25 && glyph.bbox[3] <= 410.55);
      }
      if (!wide) {
        const labels = display.glyphs.filter(g => g.matrix[4] < bounds[0]! - 6);
        assert.deepEqual(labels.map(g => g.unicode), ["0", "2", "4", "6", "8"]);
        labels.forEach((g, i) => {
          assert.ok(Math.abs(g.matrix[4] - 115.228) < 0.15);
          assert.ok(Math.abs(g.baselineY - [287.376,314.022,340.639,367.257,393.874][i]!) < 0.15);
        });
      }
      const markers = display.paths.filter(p => p.fillColor && p.fillColor.b > p.fillColor.r)
        .flatMap(p => p.segments.filter(s => s.kind === "rect"));
      assert.equal(markers.length, 3);
      markers.forEach((m, i) => {
        assert.ok(Math.abs((m.x + m.width / 2 - bounds[0]!) / (bounds[2]! - bounds[0]!) - [1,3,8][i]! / (wide ? 1000 : 10)) < 0.00001);
        assert.ok(Math.abs((m.y + m.height / 2 - bounds[1]!) / (bounds[3]! - bounds[1]!) - [2,7,4][i]! / (wide ? 1000 : 8)) < 0.00001);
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
