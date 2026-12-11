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

for (const [name, size] of [["pptx-table-2x2", 18], ["pptx-table-size24", 24]] as const)
  it(`preserves supplied table cells at ${size}pt`, async () => {
    const glyphs = (await convert(new Uint8Array(await readFile(new URL(`./fixtures/${name}.pptx`, import.meta.url)))))
      .filter(glyph => glyph.baselineY < 400);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Cell 11Cell 12Cell 21Cell 22");
    assert.ok(glyphs.every(glyph => glyph.fontSize === size));
    for (const [index, glyph] of glyphs.entries()) {
      const left = Math.floor(index / 7) % 2 === 0 ? 78 : 222;
      assert.ok(glyph.matrix[4] >= left && glyph.matrix[4] + glyph.advanceWidth <= left + 132);
    }
  });

it("keeps mixed-size cell runs ordered on a shared baseline without changing body text", async () => {
  const input = createStoredZipArchive({"ppt/slides/slide1.xml": new TextEncoder().encode(
    '<p:sld xmlns:p="p" xmlns:a="a"><p:sp><a:p><a:r><a:rPr sz="1600"/><a:t>Body</a:t></a:r></a:p></p:sp>'
    + '<p:graphicFrame><a:tbl><a:tr><a:tc><a:txBody><a:p>'
    + '<a:r><a:rPr sz="1800"/><a:t>Small</a:t></a:r><a:r><a:rPr sz="2400"/><a:t>Large</a:t></a:r>'
    + '</a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Default</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></p:graphicFrame></p:sld>')});
  const glyphs = await convert(input), text = glyphs.map(glyph => glyph.unicode).join("");
  for (const [label, size] of [["Body", 16], ["Small", 18], ["Large", 24], ["Default", 10]] as const) {
    const start = text.indexOf(label);
    assert.ok(start >= 0);
    assert.ok(glyphs.slice(start, start + label.length).every(glyph => glyph.fontSize === size), label);
  }
  const start = text.indexOf("SmallLarge"), cell = glyphs.slice(start, start + 10);
  assert.ok(start >= 0);
  assert.ok(cell.every(glyph => glyph.baselineY === cell[0]!.baselineY));
  assert.ok(Math.abs(cell[5]!.matrix[4] - cell[4]!.matrix[4] - cell[4]!.advanceWidth) < 0.01);
});
