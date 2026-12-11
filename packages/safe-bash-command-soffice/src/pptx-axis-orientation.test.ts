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

for (const x of [undefined, "minMax", "maxMin"]) for (const y of [undefined, "minMax", "maxMin"])
  it(`maps scatter points, ticks and crossings with X=${x}, Y=${y}`, async () => {
    const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
    function write(node: XmlElement, axis = ""): string {
      if (node.localName === "valAx") axis = node.children.find(child => child.localName === "axPos")!.attributes.find(a => a.name === "val")!.value;
      if (node.localName === "orientation") {
        const orientation = axis === "b" ? x : y;
        return orientation === undefined ? "" : `<c:orientation val="${orientation}"/>`;
      }
      return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(child => write(child, axis)).join("")}</${node.name}>`;
    }
    entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
    const input = createStoredZipArchive(Object.fromEntries(entries)), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/deck.pptx", input);
      let stderr = "";
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
        filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const display = PdfDocument.load(await readFuseFile(fs, "/deck.pdf")).getPage(0).evaluateDisplayList();
      const grids = display.paths.filter(path => path.strokeColor?.r === 0.8)
        .flatMap(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"));
      const left = Math.min(...grids.map(p => p.x)), right = Math.max(...grids.map(p => p.x));
      const bottom = Math.min(...grids.map(p => p.y)), top = Math.max(...grids.map(p => p.y));
      const markers = display.paths.filter(path => path.fillColor && path.fillColor.b > path.fillColor.r)
        .flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
      assert.equal(markers.length, 3);
      const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.01, `${actual} != ${expected}`);
      for (const [i, [vx, vy]] of [[1, 2], [3, 7], [8, 4]].entries()) {
        close(markers[i]!.x + markers[i]!.width / 2, left + (x === "maxMin" ? 10 - vx! : vx!) / 10 * (right - left));
        close(markers[i]!.y + markers[i]!.height / 2, bottom + (y === "maxMin" ? 10 - vy! : vy!) / 10 * (top - bottom));
      }
      assert.equal(markers[0]!.y > markers[1]!.y, y === "maxMin", "value 2 is above 7 only on reversed Y (PDF coordinates)");
      const twos = display.glyphs.filter(glyph => glyph.unicode === "2");
      assert.equal(twos.length, 2);
      close(twos[0]!.matrix[5] + 18 * 0.3, bottom + (y === "maxMin" ? 0.8 : 0.2) * (top - bottom));
      close(twos[1]!.matrix[5] - 18 * (y === "maxMin" ? 0.6 : -1.3), y === "maxMin" ? top : bottom);
      const axes = display.paths.filter(path => path.strokeColor?.r === 0)
        .map(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"))
        .filter(points => points.length === 2 && Math.hypot(points[1]!.x - points[0]!.x, points[1]!.y - points[0]!.y) > 100).flat();
      assert.equal(axes.length, 4);
      close(axes[0]!.x, x === "maxMin" ? right : left);
      close(axes[1]!.x, x === "maxMin" ? right : left);
      close(axes[2]!.y, y === "maxMin" ? top : bottom);
      close(axes[3]!.y, y === "maxMin" ? top : bottom);
      assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    } finally { await fs.destroy(); }
  });
