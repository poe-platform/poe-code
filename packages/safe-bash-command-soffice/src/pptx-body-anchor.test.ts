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
    const result = await runSofficeFileCli(['--convert-to', 'pdf', '/input.pptx'], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, '/input.pptx'), input);
    return PdfDocument.load(await readFuseFile(fs, '/input.pdf')).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
function near(actual: number, expected: number, tolerance = 0.1) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be ${expected}`);
}
it('matches the supplied WASM top/center/bottom pairwise shifts', async () => {
  const positions = [];
  for (const anchor of ['top', 'middle', 'bottom']) {
    const glyphs = await convert(new Uint8Array(await readFile(new URL(`./fixtures/pptx-body-anchor-${anchor}.pptx`, import.meta.url))));
    assert.equal(glyphs.map(g => g.unicode).join(''), 'Placed marker');
    near(glyphs[0]!.matrix[4], 72);
    positions.push(glyphs[0]!.baselineY);
  }
  near(positions[0]! - positions[1]!, 151.2 - 89.97);
  near(positions[1]! - positions[2]!, 212.37 - 151.2);
});

for (const rotation of [0, 30]) it(`anchors multiline text within asymmetric insets at ${rotation} degrees`, async () => {
  const encode = (s: string) => new TextEncoder().encode(s);
  const results = [];
  for (const anchor of ['t', 'ctr', 'b']) {
    results.push(await convert(createStoredZipArchive({
      'ppt/presentation.xml': encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
      'ppt/slides/slide1.xml': encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:sp><p:spPr><a:xfrm rot="${rotation * 60000}"><a:off x="914400" y="914400"/><a:ext cx="3657600" cy="1828800"/></a:xfrm></p:spPr><p:txBody><a:bodyPr anchor="${anchor}" lIns="127000" rIns="254000" tIns="127000" bIns="254000"/><a:p><a:r><a:rPr sz="1800"/><a:t>First</a:t></a:r><a:br/><a:r><a:rPr sz="1800"/><a:t>Second</a:t></a:r></a:p></p:txBody></p:sp></p:sld>`)
    })));
  }
  // Two 18pt lines, 24.3pt baseline spacing, and the final 3.6pt descent.
  const shift = (144 - 10 - 20 - (18 + 24.3 + 3.6)) / 2;
  const radians = rotation * Math.PI / 180;
  for (let index = 1; index < results.length; index++) {
    assert.equal(results[index]!.length, results[0]!.length);
    for (let glyph = 0; glyph < results[0]!.length; glyph++) {
      const top = results[0]![glyph]!, actual = results[index]![glyph]!;
      near(actual.matrix[4] - top.matrix[4], -Math.sin(radians) * shift * index);
      near(actual.matrix[5] - top.matrix[5], -Math.cos(radians) * shift * index);
    }
  }
});
