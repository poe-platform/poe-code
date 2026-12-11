import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = readFileSync(new URL("./fixtures/scatter-square10.pptx", import.meta.url));
const encoder = new TextEncoder(), decoder = new TextDecoder();

function deck(selected: string, crossing: string | number | undefined, reversed: boolean) {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement, axis = ""): string {
    if (node.localName === "valAx") axis = node.children.find(child => child.localName === "axPos")!.attributes.find(a => a.name === "val")!.value;
    if (node.localName === "scaling") return `<c:scaling><c:orientation val="${reversed ? "maxMin" : "minMax"}"/><c:min val="${axis === "b" ? 0 : -4}"/><c:max val="${axis === "b" ? 10 : 8}"/></c:scaling>`;
    if (node.localName === "crosses" || node.localName === "crossesAt") return "";
    if (node.localName === "majorUnit") return '<c:majorUnit val="2"/>';
    const value = axis === selected ? crossing : "autoZero";
    const cross = node.localName !== "valAx" || value === undefined ? "" : typeof value === "number"
      ? `<c:crossesAt val="${value}"/>` : `<c:crosses val="${value}"/>`;
    // Axis references, rather than XML order, identify the two scales.
    const children = node.localName === "plotArea" ? [...node.children].reverse() : node.children;
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${children.map(child => write(child, axis)).join("")}${cross}</${node.name}>`;
  }
  entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  return createStoredZipArchive(Object.fromEntries(entries));
}

// LibreOffice WASM 24.8.8: each axis's own crossing is measured on the other
// scale; max puts nextTo labels/outward ticks on the opposite side. The pinned
// VCartesianAxis::get2DAxisMainLine clamps values outside the perpendicular range.
for (const selected of ["b", "l"]) for (const crossing of [undefined, "autoZero", "min", "max", 4, -100, 100])
  for (const reversed of [false, ...(crossing === "max" || crossing === 4 ? [true] : [])])
    it(`places ${selected === "b" ? "X" : "Y"} axis, ticks and nextTo labels at ${crossing}, reversed=${reversed}`, async () => {
      const input = deck(selected, crossing, reversed), fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/deck.pptx", input);
        let stderr = "";
        const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/deck.pptx"], {
          filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf")), display = pdf.getPage(0).evaluateDisplayList();
        const grid = display.paths.filter(path => path.strokeColor?.r === 0.8)
          .flatMap(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"));
        const left = Math.min(...grid.map(p => p.x)), right = Math.max(...grid.map(p => p.x));
        const bottom = Math.min(...grid.map(p => p.y)), top = Math.max(...grid.map(p => p.y));
        const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.01, `${actual} != ${expected}`);
        const mapX = (value: number) => left + (reversed ? 1 - value / 10 : value / 10) * (right - left);
        const mapY = (value: number) => bottom + (reversed ? 1 - (value + 4) / 12 : (value + 4) / 12) * (top - bottom);
        const coordinate = typeof crossing === "number" ? crossing : crossing === "min" ? (selected === "b" ? -4 : 0)
          : crossing === "max" ? (selected === "b" ? 8 : 10) : 0;
        const axisX = mapX(selected === "l" ? Math.max(0, Math.min(10, coordinate)) : 0);
        const axisY = mapY(selected === "b" ? Math.max(-4, Math.min(8, coordinate)) : 0);
        const strokes = display.paths.filter(path => path.strokeColor?.r === 0)
          .map(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"));
        const axes = strokes.filter(points => points.length === 2 && Math.hypot(points[1]!.x - points[0]!.x, points[1]!.y - points[0]!.y) > 100);
        assert.equal(axes.length, 2);
        close(axes[0]![0]!.x, axisX); close(axes[0]![1]!.x, axisX);
        close(axes[1]![0]!.y, axisY); close(axes[1]![1]!.y, axisY);
        assert.deepEqual(pdf.extractText().split("\n").map(s => s.trim()).filter(s => s && Number.isFinite(Number(s))).map(Number).sort((a, b) => a - b),
          [-4, -2, 0, 2, 4, 6, 8, 0, 2, 4, 6, 8, 10].sort((a, b) => a - b));
        const markers = display.paths.filter(path => path.fillColor && path.fillColor.b > path.fillColor.r)
          .flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
        assert.equal(markers.length, 3);
        for (const [i, [x, y]] of [[1, 2], [3, 7], [8, 4]].entries()) {
          close(markers[i]!.x + markers[i]!.width / 2, mapX(x!));
          close(markers[i]!.y + markers[i]!.height / 2, mapY(y!));
        }
        const xSide = (selected === "b" && crossing === "max") !== reversed ? 1 : -1;
        const ySide = (selected === "l" && crossing === "max") !== reversed ? 1 : -1;
        const twos = display.glyphs.filter(glyph => glyph.unicode === "2");
        // The negative Y tick also contains a 2; the positive Y and X ticks follow.
        assert.equal(twos.length, 3);
        close(twos[1]!.matrix[5] + 18 * 0.3, mapY(2));
        assert.ok((twos[1]!.matrix[4] - axisX) * ySide > 0, "Y labels follow their own axis on the reference side");
        assert.ok((twos[2]!.matrix[5] - axisY) * xSide > 0, "X labels follow their own axis on the reference side");
        assert.ok(Math.abs(twos[2]!.matrix[5] - axisY) < 18 * 1.5);
        for (const glyph of twos) for (const clip of glyph.clipPaths ?? []) {
          for (const segment of "segments" in clip ? clip.segments : clip) if (segment.kind === "rect") {
            assert.ok(glyph.matrix[4] >= segment.x && glyph.matrix[4] + glyph.advanceWidth <= segment.x + segment.width,
              "adjacent labels must remain visible at the far edge");
            assert.ok(glyph.matrix[5] >= segment.y && glyph.matrix[5] + glyph.fontSize * 0.8 <= segment.y + segment.height,
              "adjacent labels must remain visible above the top edge");
          }
        }
        const ticks = strokes.filter(points => points.length === 2 && Math.hypot(points[1]!.x - points[0]!.x, points[1]!.y - points[0]!.y) < 10);
        assert.equal(ticks.length, 13, "one outward major tick at each numeric value");
        for (const [i, tick] of ticks.entries()) {
          if (i < 7) {
            close(tick[0]!.x, axisX); close(tick[0]!.y, mapY(-4 + i * 2)); close(tick[1]!.y, tick[0]!.y);
            assert.ok((tick[1]!.x - axisX) * ySide > 0);
          } else {
            close(tick[0]!.y, axisY); close(tick[0]!.x, mapX((i - 7) * 2)); close(tick[1]!.x, tick[0]!.x);
            assert.ok((tick[1]!.y - axisY) * xSide > 0);
          }
        }
        assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
      } finally { await fs.destroy(); }
    });

for (const selected of ["b", "l"]) for (const crossing of [NaN, Infinity])
  it(`rejects nonfinite ${selected} crossing ${crossing} without replacing output`, async () => {
    const input = deck(selected, crossing, false), fs = createMemoryFuseFileSystem(), previous = encoder.encode("previous PDF");
    try {
      await writeFuseFile(fs, "/deck.pptx", input); await writeFuseFile(fs, "/deck.pdf", previous);
      let stderr = "";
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
