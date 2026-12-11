import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); }}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

for (const [name, color] of [["pptx-table-2x2", {r:0,g:0,b:0}], ["pptx-table-red-text", {r:1,g:0,b:0}]] as const)
  it(`preserves supplied ${name} cell colors`, async () => {
    const glyphs = (await convert(new Uint8Array(await readFile(new URL(`./fixtures/${name}.pptx`, import.meta.url)))))
      .filter(glyph => glyph.baselineY < 400);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Cell 11Cell 12Cell 21Cell 22");
    for (const glyph of glyphs) assert.deepEqual(glyph.color, color);
  });

it("resolves each cell paragraph's defaults and mixed run overrides without recoloring body text", async () => {
  const input = createStoredZipArchive({"ppt/slides/slide1.xml": new TextEncoder().encode(
    '<p:sld xmlns:p="p" xmlns:a="a"><p:sp><a:p><a:r><a:t>Body</a:t></a:r></a:p></p:sp>'
    + '<p:graphicFrame><a:tbl><a:tr><a:tc><a:txBody><a:p>'
    + '<a:pPr><a:defRPr sz="1800"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></a:defRPr></a:pPr>'
    + '<a:r><a:t>Blue</a:t></a:r><a:r><a:rPr b="1" sz="2400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>Red</a:t></a:r>'
    + '</a:p><a:p><a:pPr><a:defRPr sz="1200"><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></a:defRPr></a:pPr><a:r><a:t>Green</a:t></a:r>'
    + '<a:r><a:rPr><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:rPr><a:t>Black</a:t></a:r>'
    + '</a:p></a:txBody></a:tc></a:tr></a:tbl></p:graphicFrame></p:sld>')});
  const glyphs = await convert(input), text = glyphs.map(glyph => glyph.unicode).join("");
  assert.equal(text, "BodyBlueRedGreenBlack");
  for (const [label, color, size] of [["Blue", {r:0,g:0,b:1}, 18], ["Red", {r:1,g:0,b:0}, 24], ["Green", {r:0,g:1,b:0}, 12], ["Black", {r:0,g:0,b:0}, 12]] as const) {
    const start = text.indexOf(label);
    for (const glyph of glyphs.slice(start, start + label.length)) {
      assert.deepEqual(glyph.color, color, label);
      assert.equal(glyph.fontSize, size, label);

    }
  }
  for (const glyph of glyphs.slice(0, 4)) assert.deepEqual(glyph.color, {r:0,g:0,b:0});
});
