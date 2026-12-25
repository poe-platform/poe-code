import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createQuotaFuseFileSystem} from "@poe-code/safe-fs/fs/quota";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

function document(direction: string, alignment: string, width = 120, height = 90, size = 12, lines = 1, left = 5, right = 5) {
  const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="${size * 2}"/></w:rPr>${Array.from({length: lines}, () => `<w:t>${text}</w:t>`).join('<w:br/>')}</w:r></w:p>`;
  const cell = (direction: string, text: string) => `<w:tc><w:tcPr><w:textDirection w:val="${direction}"/><w:vAlign w:val="${alignment}"/><w:tcMar><w:left w:w="${left * 20}"/><w:right w:w="${right * 20}"/><w:top w:w="100"/><w:bottom w:w="100"/></w:tcMar></w:tcPr>${paragraph(text)}</w:tc>`;
  return createStoredZipArchive({'word/document.xml': new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="${width * 20}"/><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="${height * 20}" w:hRule="exact"/></w:trPr>${cell(direction, 'Ab12')}${cell('lrTb', 'Control')}</w:tr></w:tbl><w:sectPr><w:pgMar w:left="1080" w:right="1080" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
}
async function convert(input: Uint8Array, route: string) {
  const backing = createMemoryFuseFileSystem(), fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  const original = input.slice(), files = new Map([['/input.docx', input]]);
  try {
    await writeFuseFile(fs, '/input.docx', input);
    const args = ['--headless', '--convert-to', 'pdf', '/input.docx'];
    const result = route === 'sync' ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: 'soffice', cwd: '/', env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(''), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0, 'stderr' in result ? result.stderr : '');
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, '/input.docx'), original);
    assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), route === 'sync' ? ['input.docx'] : ['input.docx', 'input.pdf']);
    return PdfDocument.load(route === 'sync' ? files.get('/input.pdf')! : await readFuseFile(fs, '/input.pdf')).getPage(0);
  } finally {await fs.destroy(); await backing.destroy();}
}

// Recorded LibreOffice WASM 2.7.2 controls: 120pt cells, 90pt rows, 5pt
// margins, Arial 12. Relative X shifts are -/+48.1 and -/+96.2pt.
for (const route of ['command', 'sync']) for (const direction of ['tbRl', 'btLr']) {
  for (const [width, height, size, lines, left, right, extent] of [
    [120, 90, 12, 1, 5, 5, 13.8],
    [160, 110, 24, 1, 7, 13, 27.6],
    [120, 70, 12, 3, 9, 3, 41.4],
    // Overflow across the cell width while each explicit line fits the row height.
    [30, 90, 24, 2, 4, 8, 55.2]
  ] as const) it(`aligns rotated cell blocks (${route}, ${direction}, ${width}/${height}, ${size}pt, ${lines} lines)`, async () => {
    const displays = [];
    for (const alignment of ['top', 'center', 'bottom']) displays.push((await convert(document(direction, alignment, width, height, size, lines, left, right), route)).evaluateDisplayList());
    const top = displays[0]!, sign = direction === 'tbRl' ? -1 : 1;
    const spare = Math.max(0, width - left - right - extent);
    assert.equal(top.glyphs.map(g => g.unicode).join(''), 'Ab12'.repeat(lines) + 'Control'.repeat(lines));
    for (const [index, display] of displays.entries()) {
      assert.deepEqual(display.paths, top.paths, 'alignment preserves table geometry');
      for (const [position, glyph] of display.glyphs.entries()) {
        const control = top.glyphs[position]!;
        if (position < 4 * lines) {
          assert.deepEqual(glyph.matrix.slice(0, 4), [0, sign, -sign, 0]);
          assert.deepEqual(glyph.clipRect, [54, 720 - height + 5, 54 + width, 715], "exact rows clip inside authored vertical margins");
          assert.ok(Math.abs(glyph.matrix[4] - control.matrix[4] - sign * spare * index / 2) < 0.002, `${glyph.matrix[4]}: expected X shift ${sign * spare * index / 2}`);
          assert.equal(glyph.matrix[5], control.matrix[5]);
        } else {
          assert.equal(glyph.matrix[4], control.matrix[4]);
          assert.ok(Math.abs(glyph.matrix[5] - control.matrix[5] + Math.max(0, height - 10 - extent) * index / 2) < 0.002);
        }
      }
    }
    if (lines > 1) {
      assert.ok(Math.abs(top.glyphs[4]!.matrix[4] - top.glyphs[0]!.matrix[4] - sign * extent / lines) < 0.002, 'line advance follows rotated block direction');
      assert.equal(top.glyphs[4]!.matrix[5], top.glyphs[0]!.matrix[5]);
    }
  });
}
for (const failure of ['output limit', 'cancel publication']) it(`preserves rotated aligned source, sentinel and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = document('tbRl', 'bottom', 120, 90, 12, 3), sentinel = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, '/input.docx', input); await writeFuseFile(fs, '/input.pdf', sentinel);
    await assert.rejects(async () => createSofficeCommand({limits: failure === 'output limit' ? {maxOutputBytes: 1} : {}}).execute({command: 'soffice', cwd: '/', env: {},
      fs: {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}}, signal: controller.signal,
      ...createCommandArguments(['--convert-to', 'pdf', '/input.docx']), stdin: toByteSource(''), stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, '/input.docx'), input);
    assert.deepEqual(await readFuseFile(fs, '/input.pdf'), sentinel);
    assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['input.docx', 'input.pdf']);
  } finally {await fs.destroy();}
});
