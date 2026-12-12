import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.pptx', input);
    const result = await runSofficeFileCli(['--headless', '--convert-to', 'pdf', '/input.pptx'], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, '/input.pptx'), input);
    return PdfDocument.load(await readFuseFile(fs, '/input.pdf')).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

it('omits the divider through the supplied horizontally merged top cell', async () => {
  const display = await convert(new Uint8Array(readFileSync(new URL('./fixtures/pptx-table-merged-horizontal.pptx', import.meta.url))));
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(''), 'MergedCell 21Cell 22');
  const dividers = display.paths.filter(path => path.strokeColor && path.segments.every(segment => (segment.kind === 'move' || segment.kind === 'line') && segment.x === 216));
  assert.deepEqual(dividers.map(path => path.segments), [[{kind: 'move', x: 216, y: 322.675}, {kind: 'line', x: 216, y: 397.325}]]);
});

for (const authoredBorders of [false, true]) for (const start of [0, 1]) it(`uses combined columns for fill and centered text with merge starting at column ${start}, authored borders: ${authoredBorders}`, async () => {
  const widths = [48, 96, 144, 72];
  const cell = (text: string, attributes = '', color = 'FFFFFF') => `<a:tc ${attributes}><a:txBody><a:p><a:pPr algn="ctr"/><a:r><a:t>${text}</a:t></a:r></a:p></a:txBody><a:tcPr>${authoredBorders ? '<a:lnL w="12700"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:lnL>' : ''}<a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:tcPr></a:tc>`;
  const top = widths.map((_, i) => i === start ? cell('Merged', 'gridSpan="2"', 'FF0000') : i === start + 1 ? cell('Covered', 'hMerge="1"', '00FF00') : cell(String(i))).join('');
  const bottom = widths.map((_, i) => cell(String.fromCharCode(65 + i))).join('');
  const encode = (text: string) => new TextEncoder().encode(text);
  const display = await convert(createStoredZipArchive({
    'ppt/presentation.xml': encode('<p:sldSz cx="9144000" cy="6858000"/>'),
    'ppt/slides/slide1.xml': encode(`<p:graphicFrame><a:off x="914400" y="914400"/><a:ext cx="4572000" cy="1828800"/><a:tbl><a:tblGrid>${widths.map(w => `<a:gridCol w="${w * 12700}"/>`).join('')}</a:tblGrid><a:tr h="914400">${top}</a:tr><a:tr h="914400">${bottom}</a:tr></a:tbl></p:graphicFrame>`)
  }));
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(''), start === 0 ? 'Merged23ABCD' : '0Merged3ABCD');
  const fills = display.paths.filter(path => path.fillColor);
  assert.equal(fills.length, 7);
  const left = 72 + widths.slice(0, start).reduce((sum, w) => sum + w, 0);
  const width = widths[start]! + widths[start + 1]!;
  assert.deepEqual(fills[start]!.fillColor, {r: 1, g: 0, b: 0});
  assert.deepEqual(fills[start]!.segments, [{kind: 'rect', x: left, y: 396, width, height: 72}]);
  const merged = display.glyphs.slice(start, start + 6);
  const textWidth = merged.reduce((sum, glyph) => sum + glyph.advanceWidth, 0);
  assert.ok(Math.abs(merged[0]!.matrix[4] - (left + (width - textWidth) / 2)) < 0.02);
  const dividers = display.paths.filter(path => {
    const [from, to] = path.segments;
    return path.strokeColor && from?.kind === 'move' && to?.kind === 'line' && from.x === to.x && from.y !== to.y && from.x > 72 && from.x < 432;
  });
  assert.equal(dividers.length, 5);
  assert.ok(dividers.every(path => {
    const from = path.segments[0]!;
    return from.kind === 'move' && (from.x !== left + widths[start]! || from.y < 396);
  }));
});
