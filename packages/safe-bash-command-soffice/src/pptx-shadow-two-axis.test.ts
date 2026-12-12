import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

// Bounds recorded from LibreOffice WASM 24.8.8.0.0, converter 2.7.2
// (LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1).
// The sx=100000 control deliberately retains its observed unscaled height.
for (const [sx, sy, alignment, bounds] of [
  [50000, 150000, "tl", [294.009, 287.972, 365.981, 395.915]],
  [50000, 150000, "br", [365.981, 251.972, 437.981, 359.943]],
  [50000, 150000, "ctr", [329.981, 269.972, 401.981, 377.915]],
  [50000, -150000, "tl", [294.009, 180.085, 365.981, 288.028]],
  [50000, -150000, "br", [365.981, 360.028, 437.981, 467.972]],
  [-50000, 150000, "tl", [222.038, 287.972, 294.038, 395.915]],
  [100000, 150000, "tl", [293.981, 287.972, 437.953, 359.943]],
  [50000, 100000, "tl", [294.009, 287.972, 365.981, 359.943]],
  [50000, 0, "tl", undefined]
] as const) for (const blur of [0, 2]) {
  it(`retains shadow scales ${sx}/${sy} at ${alignment} with ${blur}pt blur`, async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const input = createStoredZipArchive({
      "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
      "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="3657600" y="3657600"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:effectLst><a:outerShdw sx="${sx}" sy="${sy}" algn="${alignment}" dist="76200" dir="0" blurRad="${blur * 12700}" rotWithShape="0"><a:srgbClr val="000000"><a:alpha val="50000"/></a:srgbClr></a:outerShdw></a:effectLst></p:spPr></p:sp></p:spTree></p:cSld></p:sld>`)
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
      assert.equal(stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), display = page.evaluateDisplayList();
      assert.equal(page.width, 720);
      assert.equal(page.height, 540);
      const foreground = display.paths.at(-1)!;
      assert.deepEqual(foreground.fillColor, {r: 1, g: 0, b: 0});
      assert.equal(foreground.fillAlpha, 1);
      assert.deepEqual(foreground.segments, [{kind: "rect", x: 288, y: 180, width: 144, height: 72}]);
      assert.equal(display.paths.length, bounds && !blur ? 2 : 1);
      assert.equal(display.images.length, bounds && blur ? 1 : 0);
      if (!bounds) return;
      let actual: number[];
      if (blur) {
        const shadow = display.images[0]!, matrix = shadow.matrix;
        assert.ok(shadow.width * shadow.height <= 250000);
        assert.ok(shadow.decodedRgba!.some((value, i) => i % 4 === 3 && value > 0 && value < 128));
        assert.equal(shadow.decodedRgba!.reduce((max, value, i) => i % 4 === 3 ? Math.max(max, value) : max, 0), 128);
        actual = [matrix[4] + blur, 540 - matrix[5] - matrix[3] + blur,
          matrix[4] + matrix[0] - blur, 540 - matrix[5] - blur];
      } else {
        const shadow = display.paths[0]!, rect = shadow.segments[0]!;
        assert.deepEqual(shadow.fillColor, {r: 0, g: 0, b: 0});
        assert.equal(shadow.fillAlpha, 0.5);
        assert.equal(rect.kind, "rect");
        if (rect.kind !== "rect") return;
        actual = [rect.x, 540 - rect.y - rect.height, rect.x + rect.width, 540 - rect.y];
      }
      actual.forEach((value, i) => assert.ok(Math.abs(value - bounds[i]!) < 0.1, `${actual} vs ${bounds}`));
    } finally { await fs.destroy(); }
  });
}
