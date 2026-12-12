import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

for (const heights of [[36, 72], [36, 72, 48]]) it(`retains a cell spanning ${heights.length} PPTX rows`, async () => {
  const fs = createMemoryFuseFileSystem();
  const cell = (attributes: string, text: string, color: string) => `<a:tc ${attributes}><a:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></a:txBody><a:tcPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:tcPr></a:tc>`;
  const rows = [...heights, 36].map((height, row) => `<a:tr h="${height * 12700}">${cell(row === 0 ? `rowSpan="${heights.length}"` : row < heights.length ? 'vMerge="1"' : '', row === 0 ? 'Merged' : row < heights.length ? 'Covered' : 'After', row === 0 ? 'FF0000' : 'FFFFFF')}${cell('', `Right${row}`, 'FFFFFF')}</a:tr>`).join('');
  const input = createStoredZipArchive({
    'ppt/presentation.xml': new TextEncoder().encode('<p:sldSz cx="9144000" cy="6858000"/>'),
    'ppt/slides/slide1.xml': new TextEncoder().encode(`<p:graphicFrame><a:off x="914400" y="914400"/><a:ext cx="3657600" cy="914400"/><a:tbl><a:tblGrid><a:gridCol w="1828800"/><a:gridCol w="1828800"/></a:tblGrid>${rows}</a:tbl></p:graphicFrame>`)
  });
  try {
    await writeFuseFile(fs, '/input.pptx', input);
    const result = await runSofficeFileCli(['--headless', '--convert-to', 'pdf', '/input.pptx'], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, '/input.pptx'), input);
    const display = PdfDocument.load(await readFuseFile(fs, '/input.pdf')).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(''), 'Merged' + heights.map((_, row) => `Right${row}`).join('') + `AfterRight${heights.length}`);
    const fills = display.paths.filter(path => path.fillColor).flatMap(path => path.segments.filter(segment => segment.kind === 'rect'));
    const merged = fills.find(frame => frame.x === 72 && frame.height === heights.reduce((sum, height) => sum + height, 0));
    assert.ok(merged, 'merged fill spans the combined row heights');
    const frames = display.paths.filter(path => path.strokeColor).flatMap(path => path.segments.filter(segment => segment.kind === 'rect'));
    assert.ok(frames.some(frame => frame.x === 72 && frame.height === merged.height && frame.width === 144));
    let top = 468;
    for (const height of heights) {
      assert.ok(frames.some(frame => frame.x === 216 && frame.y === top - height && frame.width === 144 && frame.height === height), 'neighbor keeps its own row border');
      top -= height;
    }
    assert.equal(frames.filter(frame => frame.x === 72 && frame.y > merged.y && frame.y < 468).length, 0, 'no horizontal border crosses the merged cell');
  } finally { await fs.destroy(); }
});

it('preserves the supplied vertical merge fixture', async () => {
  const fs=createMemoryFuseFileSystem();
  const input=new Uint8Array(await readFile(new URL('./fixtures/pptx-table-merged-vertical.pptx',import.meta.url)));
  try {
    await writeFuseFile(fs,'/input.pptx',input);
    const result=await runSofficeFileCli(['--headless','--convert-to','pdf','/input.pptx'],{
      filesystem:fs,stdout:{async write(){}},stderr:{async write(bytes){assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode,0);
    assert.deepEqual(await readFuseFile(fs,'/input.pptx'),input);
    const display=PdfDocument.load(await readFuseFile(fs,'/input.pdf')).getPage(0).evaluateDisplayList();
    const edges=display.paths.filter(path=>path.strokeColor).map(path=>path.segments);
    assert.ok(edges.some(edge=>JSON.stringify(edge)===JSON.stringify([{kind:'move',x:214.675,y:396},{kind:'line',x:361.325,y:396}])), 'right cells retain the divider');
    assert.ok(edges.some(edge=>JSON.stringify(edge)===JSON.stringify([{kind:'move',x:72,y:322.675},{kind:'line',x:72,y:469.325}])), 'left border spans both rows');
    assert.equal(edges.some(edge=>edge.some(point=>point.kind==='line'&&point.y===396&&point.x<216)),false,'no divider crosses the merged column');
  } finally {await fs.destroy();}
});
