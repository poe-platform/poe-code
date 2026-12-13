import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const cases = [[0, 0], [18, 0], [0, 18], [6, 18], [36, 18], [18, 18]];
function fixture(margins: number[], alignment = "bottom", spacing?: number, rowSpacing?: number, exact = true) {
  const paragraph = '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Alpha beta gamma delta epsilon zeta</w:t></w:r></w:p>';
  const rows = [margins, [0, 0]].map((pads, row) => `<w:tr><w:trPr>${exact ? '<w:trHeight w:val="2000" w:hRule="exact"/>' : ''}${row === 0 && rowSpacing !== undefined ? `<w:tblCellSpacing w:w="${rowSpacing}" w:type="dxa"/>` : ''}</w:trPr>${pads.map(bottom => `<w:tc><w:tcPr><w:vAlign w:val="${alignment}"/><w:tcMar><w:bottom w:w="${bottom * 20}" w:type="dxa"/></w:tcMar></w:tcPr>${paragraph}</w:tc>`).join('')}</w:tr>`).join('');
  return createStoredZipArchive({'word/document.xml': new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/>${spacing === undefined ? '' : `<w:tblCellSpacing w:w="${spacing}" w:type="dxa"/>`}<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side => `<w:${side} w:val="nil"/>`).join('')}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${rows}</w:tbl><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`)});
}
async function convert(input: Uint8Array, route: string) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([['/input.docx', input]]);
  try {
    await writeFuseFile(fs, '/input.docx', input);
    const args = ['--headless', '--convert-to', 'pdf', '/input.docx'];
    let stderr = '';
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === 'sync' ? runSofficeCliSync(args, files) : route === 'async' ? await runSofficeCli(args, files) : route === 'file' ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: 'soffice', cwd: '/', env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(''), ...io});
    assert.equal(result.exitCode, 0, 'stderr' in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, '/input.docx'), original);
    const pdf = PdfDocument.load(route === 'sync' || route === 'async' ? files.get('/input.pdf')! : await readFuseFile(fs, '/input.pdf'));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
// Recorded LibreOffice WASM 2.7.2 controls: first-row baselines measured from
// the page top are 155.65/169.45 minus the row's maximum bottom margin.
for (const route of ['sync', 'command', 'file', 'async']) it(`shares the maximum bottom margin within each collapsed DOCX row (${route})`, async () => {
  const control = await convert(fixture([0, 0]), route);
  for (const margins of cases) {
    const actual = await convert(fixture(margins), route);
    assert.equal(actual.glyphs.map(g => g.unicode).join(''), 'Alpha beta gammadelta epsilon zeta'.repeat(4));
    assert.deepEqual(actual.paths, control.paths);
    for (const [index, glyph] of actual.glyphs.entries()) {
      const before = control.glyphs[index]!;
      const shift = before.baselineY > 600 ? Math.max(...margins) : 0;
      assert.ok(Math.abs(glyph.baselineY - before.baselineY - shift) < 0.002, `${margins}: glyph ${index}, ${glyph.baselineY} != ${before.baselineY + shift}`);
      assert.equal(glyph.matrix[4], before.matrix[4]);
      assert.equal(glyph.fontName, before.fontName);
      assert.equal(glyph.fontSize, 12);
      assert.deepEqual(glyph.color, before.color);
    }
    assert.ok(Math.abs(actual.glyphs[0]!.baselineY - (792 - 155.65 + Math.max(...margins))) < 0.002);
  }
});
for (const route of ['sync', 'file']) {
  it(`respects vertical alignment and automatic row height (${route})`, async () => {
    for (const alignment of ['top', 'center', 'bottom']) for (const exact of [true, false]) {
      const actual = await convert(fixture([6, 18], alignment, undefined, undefined, exact), route);
      const equal = await convert(fixture([18, 18], alignment, undefined, undefined, exact), route);
      assert.deepEqual(actual, equal);
    }
  });
  it(`keeps separated rows independent and honors a zero row spacing override (${route})`, async () => {
    for (const [spacing, rowSpacing] of [[120, undefined], [undefined, 120]]) {
      const actual = await convert(fixture([0, 18], 'bottom', spacing, rowSpacing), route);
      assert.ok(Math.abs(actual.glyphs['Alpha beta gammadelta epsilon zeta'.length]!.baselineY - actual.glyphs[0]!.baselineY - 18) < 0.002);
    }
    assert.deepEqual(await convert(fixture([0, 18], 'bottom', 120, 0), route), await convert(fixture([18, 18]), route));
  });
}
for (const run of [runSofficeCli, runSofficeCliSync]) it(`preserves authored bottom margins in DOCX round trips (${run.name})`, async () => {
  const input = fixture([6, 18]), files = new Map([['/input.docx', input]]);
  const result = await run(['--convert-to', 'docx', '--outdir', '/output', '/input.docx'], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(readZipArchiveEntries(files.get('/output/input.docx')!).get('word/document.xml'), readZipArchiveEntries(input).get('word/document.xml'));
});
for (const failure of ['input limit', 'output limit', 'cancel publication']) it(`cleans up bottom-padding conversion on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = fixture([6, 18]), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, '/input.docx', input); await writeFuseFile(fs, '/input.pdf', previous);
    const limits = failure === 'input limit' ? {maxInputBytes: 1} : failure === 'output limit' ? {maxOutputBytes: 1} : {};
    await assert.rejects(async () => createSofficeCommand({limits}).execute({command: 'soffice', cwd: '/', env: {},
      fs: {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}}, signal: controller.signal,
      ...createCommandArguments(['--convert-to', 'pdf', '/input.docx']), stdin: toByteSource(''), stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, '/input.docx'), input);
    assert.deepEqual(await readFuseFile(fs, '/input.pdf'), previous);
    assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['input.docx', 'input.pdf']);
  } finally {await fs.destroy();}
});
