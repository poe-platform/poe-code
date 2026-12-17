import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStoredZipArchive, sofficeCommands } from "../../src/commands/soffice/index.js";

test("bundled soffice renders a transparent PPTX path gradient", async () => {
  const input = createStoredZipArchive({
    "ppt/slides/slide1.xml": new TextEncoder().encode('<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"><a:alpha val="50000"/></a:srgbClr></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"><a:alpha val="50000"/></a:srgbClr></a:gs></a:gsLst><a:path path="circle"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path></a:gradFill></p:spPr><p:txBody><a:p><a:r><a:t>Gradient</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>')
  });
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    const result = await shell.exec("soffice --headless --convert-to pdf /input.pptx");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
    assert.equal(page.extractText().trim(), "Gradient");
    const raster = decodePngImage(page.renderToPng({scale:1}));
    const pixel = (x: number, y: number) => [...raster.data.subarray((y*raster.width+x)*4,(y*raster.width+x)*4+3)];
    const center = pixel(144,108);
    assert.ok(Math.abs(center[0]! - 128) <= 4 && Math.abs(center[1]! - 128) <= 4 && center[2]! >= 250, `${center}`);
    assert.deepEqual(pixel(50,108), [255,255,255]);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
