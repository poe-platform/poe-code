import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

// Shadow bounds recorded from actual LibreOffice WASM 24.8.8.0.0 PDFs.
// The foreground is at 288..432pt; every shadow has a six-point right offset.
for (const [scale, alignment, bounds] of [
  [-50000, "l", [222.038, 294.038]],
  [-50000, "r", [438.009, 509.981]],
  [-50000, "ctr", [330.009, 402.009]],
  [-150000, "l", [78.094, 294.038]],
  [-150000, "r", [438.009, 653.981]],
  [-150000, "ctr", [258.066, 474.009]],
  [50000, "l", [294.009, 365.981]],
  [50000, "r", [365.981, 437.981]],
  [150000, "l", [293.981, 509.924]],
  [150000, "r", [221.981, 437.953]],
  [0, "l", undefined],
  [0, "r", undefined]
] as const) for (const blur of [0, 2]) {
  it(`reflects ${scale / 1000}% shadow around ${alignment} anchor with ${blur}pt blur`, async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const input = createStoredZipArchive({
      "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
      "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="3657600" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:effectLst><a:outerShdw sx="${scale}" algn="${alignment}" dist="76200" dir="0" blurRad="${blur * 12700}"><a:srgbClr val="000000"/></a:outerShdw></a:effectLst></p:spPr></p:sp></p:spTree></p:cSld></p:sld>`)
    });
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.pptx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.pptx"]),
        stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
      const page = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0);
      const display = page.evaluateDisplayList(), foreground = display.paths.at(-1)!;
      assert.deepEqual(foreground.fillColor, {r: 1, g: 0, b: 0});
      assert.equal(foreground.fillAlpha, 1);
      assert.deepEqual(foreground.segments, [{kind: "rect", x: 288, y: 396, width: 144, height: 72}]);
      assert.equal(display.paths.length, bounds && !blur ? 2 : 1);
      assert.equal(display.images.length, bounds && blur ? 1 : 0);
      if (!bounds) return;
      if (blur) {
        const shadow = display.images[0]!;
        assert.ok(shadow.width * shadow.height <= 250000);
        assert.ok(shadow.decodedRgba!.some((value, i) => i % 4 === 3 && value > 0 && value < 255));
        assert.ok(Math.abs(shadow.matrix[4] - (bounds[0] - blur)) < 0.1, "blur left follows signed anchor");
        assert.ok(Math.abs(shadow.matrix[4] + shadow.matrix[0] - (bounds[1] + blur)) < 0.1, "blur right follows signed anchor");
        assert.equal(shadow.matrix[3], 76);
        assert.equal(shadow.matrix[5], 394);
      } else {
        const shadow = display.paths[0]!, rect = shadow.segments[0]!;
        assert.deepEqual(shadow.fillColor, {r: 0, g: 0, b: 0});
        assert.equal(shadow.fillAlpha, 1);
        assert.equal(rect.kind, "rect");
        if (rect.kind !== "rect") return;
        const actual = [rect.x, 540 - rect.y - rect.height, rect.x + rect.width, 540 - rect.y];
        const expected = [bounds[0], 71.972, bounds[1], 143.943];
        actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]!) < 0.1, `${actual} vs ${expected}`));
        const raster = decodePngImage(page.renderToPng({scale: 1}));
        for (let x = 0; x < raster.width; x++) {
          const at = (100 * raster.width + x) * 4;
          const color: number[] = x >= 288 && x < 432 ? [255, 0, 0, 255]
            : x >= Math.round(bounds[0]) && x < Math.round(bounds[1]) ? [0, 0, 0, 255] : [255, 255, 255, 255];
          assert.deepEqual([...raster.data.slice(at, at + 4)], color, `visible paint at x=${x}`);
        }
      }
    } finally { await fs.destroy(); }
  });
}
