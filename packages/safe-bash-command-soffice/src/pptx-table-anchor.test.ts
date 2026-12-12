import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.pptx', input);
    const result = await runSofficeFileCli(['--headless', '--convert-to', 'pdf', '/input.pptx'], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, '/input.pptx'), input);
    return PdfDocument.load(await readFuseFile(fs, '/input.pdf')).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function near(actual: number, expected: number, tolerance = 0.15) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be ${expected}`);
}
it('matches recorded WASM table anchor deltas without moving the table or horizontal text', async () => {
  const results: Awaited<ReturnType<typeof convert>>[] = [];
  for (const anchor of ['t', 'ctr', 'b']) {
    results.push(await convert(new Uint8Array(await readFile(new URL(`./fixtures/pptx-table-anchor-${anchor}.pptx`, import.meta.url)))));
  }
  for (let index = 0; index < results.length; index++) {
    const actual = results[index]!, top = results[0]!;
    assert.deepEqual(actual.paths, top.paths);
    assert.equal(actual.glyphs.map(g => g.unicode).join(''), 'Cell 11Cell 12Cell 21Cell 22');
    actual.glyphs.forEach((glyph, i) => {
      near(glyph.matrix[4], top.glyphs[i]!.matrix[4], 0.002);
      // Recorded LibreOffice WASM baselines: 91.928, 114.265, 136.573pt.
      near(top.glyphs[i]!.matrix[5] - glyph.matrix[5], [0, 22.337, 44.645][index]!);
    });
  }
});

for (const alignment of ['l', 'ctr', 'r']) for (const wrapped of [false, true]) {
  it(`anchors the complete ${wrapped ? 'wrapped' : 'multiline'} block with asymmetric insets and ${alignment} alignment`, async () => {
    const results: Awaited<ReturnType<typeof convert>>[] = [];
    for (const anchor of ['t', 'ctr', 'b']) {
      const text = wrapped ? '<a:r><a:rPr sz="1800"/><a:t>First second third fourth fifth</a:t></a:r>' : '<a:r><a:rPr sz="1800"/><a:t>First</a:t></a:r><a:br/><a:r><a:rPr sz="1800"/><a:t>Second</a:t></a:r>';
      const xml = `<p:graphicFrame><a:ext cx="1905000" cy="2540000"/><a:tbl><a:tr h="2540000"><a:tc><a:txBody><a:p><a:pPr algn="${alignment}"/>${text}</a:p><a:p><a:r><a:rPr sz="1800"/><a:t>Last</a:t></a:r></a:p></a:txBody><a:tcPr anchor="${anchor}" marL="127000" marR="254000" marT="127000" marB="381000"/></a:tc></a:tr></a:tbl></p:graphicFrame>`;
      results.push(await convert(createStoredZipArchive({'ppt/slides/slide1.xml': new TextEncoder().encode(xml)})));
    }
    const top = results[0]!, baselines = [...new Set(top.glyphs.map(g => g.matrix[5]))];
    assert.ok(baselines.length >= 3);
    // 18pt Arial's device-rounded ascent/descent occupy 20.25pt.
    const contentHeight = baselines[0]! - baselines.at(-1)! + 20.25;
    const shift = (200 - 10 - 30 - contentHeight) / 2;
    assert.ok(shift > 0);
    for (let index = 1; index < results.length; index++) {
      const actual = results[index]!;
      assert.deepEqual(actual.paths, top.paths);
      assert.equal(actual.glyphs.map(g => g.unicode).join(''), top.glyphs.map(g => g.unicode).join(''));
      actual.glyphs.forEach((glyph, i) => {
        near(glyph.matrix[4], top.glyphs[i]!.matrix[4], 0.002);
        near(top.glyphs[i]!.matrix[5] - glyph.matrix[5], shift * index, 0.002);
      });
    }
  });
}
