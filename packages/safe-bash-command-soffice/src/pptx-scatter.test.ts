import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = new Uint8Array(readFileSync(new URL("./fixtures/chart-scatter.pptx", import.meta.url)));
const encoder = new TextEncoder(), decoder = new TextDecoder();

for (const variant of ["original", "bounds", "unsorted and missing"] as const) it(`renders numeric PPTX scatter pairs: ${variant}`, async () => {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement, parent = "", axis = ""): string {
    if (node.localName === "valAx") axis = node.children.find(child => child.localName === "axPos")!.attributes.find(a => a.name === "val")!.value;
    if (variant === "unsorted and missing" && node.localName === "scatterStyle") return '<c:scatterStyle val="marker"/>';
    if (variant !== "original" && parent === "valAx" && node.localName === "scaling")
      return `<c:scaling><c:min val="${axis === "b" ? -2 : -5}"/><c:max val="${axis === "b" ? 10 : 15}"/></c:scaling>`;
    if (variant === "unsorted and missing" && (node.localName === "xVal" || node.localName === "yVal")) {
      const pairs = node.localName === "xVal" ? [[2, 1], [0, 8], [4, 100], [1, 3], [5, ""], [6, 100]] : [[1, 7], [3, 99], [0, 4], [2, 2], [5, 100], [6, ""]];
      return `<${node.name}><c:numLit>${pairs.map(([id, value]) => `<c:pt idx="${id}"><c:v>${value}</c:v></c:pt>`).join("")}</c:numLit></${node.name}>`;
    }
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName, axis)).join("")}</${node.name}>`;
  }
  if (variant !== "original") entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  const input = variant === "original" ? original : createStoredZipArchive(Object.fromEntries(entries));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/deck.pptx", input);
  let stderr = "";
  try {
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/deck.pptx"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf"));
    assert.ok(pdf.extractText().includes("Measured"));
    const display = pdf.getPage(0).evaluateDisplayList();
    const markers = display.paths.filter(path => path.fillColor && path.fillColor.b > path.fillColor.r)
      .flatMap(path => path.segments.filter(segment => segment.kind === "rect"))
      .filter(rect => rect.width < 10).sort((a, b) => a.x - b.x);
    assert.equal(markers.length, 3, "only complete pairs produce markers");
    assert.ok(Math.abs((markers[1]!.x - markers[0]!.x) / (markers[2]!.x - markers[1]!.x) - 2 / 5) < 0.001);
    assert.ok(Math.abs((markers[1]!.y - markers[0]!.y) / (markers[2]!.y - markers[0]!.y) - 5 / 2) < 0.001);
    if (variant !== "original") {
      // Legend width follows the resolved font. Check values against the drawn
      // axes rather than fixing plot margins to one font's advances.
      const grid = display.paths.filter(path => path.strokeColor?.r === 0.8)
        .flatMap(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"));
      const left = Math.min(...grid.map(point => point.x)), right = Math.max(...grid.map(point => point.x));
      const bottom = Math.min(...grid.map(point => point.y)), top = Math.max(...grid.map(point => point.y));
      assert.ok(right > left && top > bottom);
      for (const [i, [x, y]] of [[1, 2], [3, 7], [8, 4]].entries()) {
        assert.ok(Math.abs(markers[i]!.x + markers[i]!.width / 2 - (left + (x! + 2) / 12 * (right - left))) < 0.01);
        assert.ok(Math.abs(markers[i]!.y + markers[i]!.height / 2 - (bottom + (y! + 5) / 20 * (top - bottom))) < 0.01);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
  } finally { await fs.destroy(); }
});

for (const mode of ["budget", "cancel"] as const) it(`preserves scatter source and output on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encoder.encode("previous PDF");
  await writeFuseFile(fs, "/deck.pptx", original);
  await writeFuseFile(fs, "/deck.pdf", previous);
  const failure = new Error("cancel scatter export");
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
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), original);
    assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
  } finally { await fs.destroy(); }
});
