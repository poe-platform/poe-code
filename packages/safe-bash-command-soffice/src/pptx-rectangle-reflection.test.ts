import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8 output, converter 2.7.2. No live oracle.
// All input widths (including the flipH controls) are normalized to 25560 EMU,
// the reference's hundredth-mm width, to isolate traversal from width rounding.
for (const reflection of ["plain", "flipV", "flipHV", "flipH"]) for (const stroke of ["dash", "solid"])
it(`matches the complete recorded rectangle paint for ${reflection} ${stroke}`, async () => {
  const name = reflection === "flipH" ? `shape-outline-adj-flipH-${stroke}` : `dash-flip-reduced-${reflection}-${stroke}`;
  const fixture = (extension: string) => new Uint8Array(readFileSync(new URL(`./fixtures/pptx-rectangle-reflection/${name}.${extension}`, import.meta.url)));
  const input = fixture("pptx"), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.pptx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    const actual = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
    const expected = PdfDocument.load(fixture("pdf")).getPage(0);
    const outline = actual.evaluateDisplayList().paths.find(path => path.strokeColor?.b === 1)!;
    const reference = expected.evaluateDisplayList().paths.find(path => path.strokeColor?.b === 1)!;
    assert.deepEqual(actual.evaluateDisplayList().paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 0).map(path => path.fillColor),
      expected.evaluateDisplayList().paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 0).map(path => path.fillColor));
    assert.ok(Math.abs(outline.strokeWidth! - reference.strokeWidth!) < 0.02);
    if (stroke === "dash") {
      // Compare the complete traversal, allowing only source-unit coordinate rounding.
      const points = outline.segments.filter(segment => segment.kind === "move" || segment.kind === "line");
      const recorded = reference.segments.filter(segment => segment.kind === "move" || segment.kind === "line");
      for (const [index, point] of points.entries()) {
        const target = recorded[index]!;
        assert.ok(target && Math.abs(point.x - target.x) < 0.1 && Math.abs(point.y - target.y) < 0.1, `contour point ${index}: ${JSON.stringify(point)} != ${JSON.stringify(target)}`);
      }
    }
    const raster = decodePngImage(actual.renderToPng({scale: 4}));
    const recorded = decodePngImage(expected.renderToPng({scale: 4}));
    assert.equal(raster.width, recorded.width);
    assert.equal(raster.height, recorded.height);
    const blue = (data: Uint8Array, pixel: number) => data[pixel * 4]! < 128 && data[pixel * 4 + 1]! < 128 && data[pixel * 4 + 2]! > 192;
    let displaced = 0;
    for (let y = 1; y < raster.height - 1; y++) for (let x = 1; x < raster.width - 1; x++) {
      const pixel = y * raster.width + x;
      for (const [source, target] of [[raster.data, recorded.data], [recorded.data, raster.data]]) {
        if (!blue(source!, pixel) || blue(target!, pixel)) continue;
        let near = false;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++)
          near ||= blue(target!, pixel + dy * raster.width + dx);
        if (!near) displaced++;
      }
    }
    assert.equal(displaced, 0, "all painted dash pixels match within 0.25pt source rounding");
  } finally { await fs.destroy(); }
});


it("keeps text upright and in place through rectangle reflections and rotation", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  for (const rotation of [0, 5400000]) {
    let ordinary;
    for (const reflection of ['', 'flipV="true"', 'flipV="1" flipH="1"', 'flipV="false"', 'flipV="0"']) {
      const input = createStoredZipArchive({
        "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
        "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm ${reflection} rot="${rotation}"><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/><a:noFill/><a:ln w="25400"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill><a:prstDash val="dash"/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Upright</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)
      });
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.pptx", input);
        const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
          filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
        });
        assert.equal(result.exitCode, 0);
        const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
        assert.ok(pdf.extractText().includes("Upright"));
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        if (!reflection) ordinary = glyphs;
        else assert.deepEqual(glyphs, ordinary);
      } finally { await fs.destroy(); }
    }
  }
});
