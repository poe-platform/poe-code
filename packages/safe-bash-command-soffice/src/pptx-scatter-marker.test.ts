import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = readFileSync(new URL("./fixtures/scatter-square10.pptx", import.meta.url));
const encoder = new TextEncoder(), decoder = new TextDecoder();
function deck(symbol?: string, override = false) {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement): string {
    if (node.localName === "marker") return symbol === undefined ? "" : `<c:marker><c:symbol val="${symbol}"/></c:marker>`;
    const attributes = node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("");
    const point = node.localName === "ser" && override ? '<c:dPt><c:idx val="1"/><c:marker><c:symbol val="circle"/></c:marker></c:dPt><c:dPt><c:idx val="2"/><c:marker><c:symbol val="none"/></c:marker></c:dPt>' : "";
    return `<${node.name}${attributes}>${escapeXlsx(node.text)}${node.children.map(write).join("")}${point}</${node.name}>`;
  }
  entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const symbol of ["square", "circle", "none", undefined, "auto"]) for (const override of [false, true]) {
  it(`renders scatter ${symbol ?? "default"} markers with point overrides=${override}`, async () => {
    const input = deck(symbol, override), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/deck.pptx", input);
    let stderr = "";
    try {
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
        filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf"));
      const display = pdf.getPage(0).evaluateDisplayList();
      const paths = display.paths.filter(path => path.fillColor && path.fillColor.b > path.fillColor.r);
      const grid = display.paths.filter(path => path.strokeColor?.r === 0.8)
        .flatMap(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"));
      const left = Math.min(...grid.map(point => point.x)), right = Math.max(...grid.map(point => point.x));
      const bottom = Math.min(...grid.map(point => point.y)), top = Math.max(...grid.map(point => point.y));
      const expected = override ? [symbol, "circle", "none"] : [symbol, symbol, symbol];
      assert.equal(paths.length, expected.filter(value => value !== "none").length);
      for (const [index, shape] of expected.filter(value => value !== "none").entries()) {
        assert.equal(paths[index]!.segments.filter(segment => segment.kind === "cubic").length, shape === "circle" ? 4 : 0);
        assert.equal(paths[index]!.segments.filter(segment => segment.kind === "rect").length, shape === "circle" ? 0 : 1);
      }
      const centers = [[1, 2], [3, 7], [8, 4]].filter((_, index) => expected[index] !== "none");
      for (const [index, path] of paths.entries()) {
        const rectangle = path.segments.find(segment => segment.kind === "rect");
        const vertices = path.segments.filter(segment => segment.kind === "move" || segment.kind === "cubic");
        const x = rectangle ? rectangle.x + rectangle.width / 2 : (Math.min(...vertices.map(v => v.x)) + Math.max(...vertices.map(v => v.x))) / 2;
        const y = rectangle ? rectangle.y + rectangle.height / 2 : (Math.min(...vertices.map(v => v.y)) + Math.max(...vertices.map(v => v.y))) / 2;
        assert.ok(Math.abs(x - (left + centers[index]![0]! / 10 * (right - left))) < 0.001);
        assert.ok(Math.abs(y - (bottom + centers[index]![1]! / 10 * (top - bottom))) < 0.001);
      }
      assert.deepEqual(pdf.extractText().split("\n").map(text => text.trim()).filter(Boolean).sort(), ["0", "0", "10", "10", "2", "2", "4", "4", "6", "6", "8", "8"].sort());
      assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    } finally { await fs.destroy(); }
  });
}
