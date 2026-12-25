import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createQuotaFuseFileSystem} from "@poe-code/safe-fs/fs/quota";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

function document(direction: string, alignment: string, lines: string[], width = 150, height = 100, top = 5, bottom = 5, left = 5, right = 5) {
  const paragraph = (lines: string[], size: number) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman"/><w:sz w:val="${size * 2}"/></w:rPr>${lines.map(text => `<w:t>${text}</w:t>`).join('<w:br/>')}</w:r></w:p>`;
  return createStoredZipArchive({'word/document.xml': new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="${width * 20}"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="${height * 20}" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:textDirection w:val="${direction}"/><w:vAlign w:val="${alignment}"/><w:tcMar><w:top w:w="${top * 20}"/><w:bottom w:w="${bottom * 20}"/><w:left w:w="${left * 20}"/><w:right w:w="${right * 20}"/></w:tcMar></w:tcPr>${paragraph(lines, 24)}</w:tc><w:tc>${paragraph(['Control'], 12)}</w:tc></w:tr></w:tbl><w:sectPr><w:pgMar w:left="1080" w:right="1080" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
}
async function convert(input: Uint8Array, route: string) {
  const backing = createMemoryFuseFileSystem(), fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  const original = input.slice(), files = new Map([['/input.docx', input]]);
  try {
    await writeFuseFile(fs, '/input.docx', input);
    const args = ['--headless', '--convert-to', 'pdf', '/input.docx'];
    let stderr = '';
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === 'command' ? await createSofficeCommand().execute({command: 'soffice', cwd: '/', env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(''), ...io})
      : route === 'file' ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : route === 'sync' ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, 'stderr' in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get('/input.docx'), original);
    assert.deepEqual(await readFuseFile(fs, '/input.docx'), original);
    const onFilesystem = route === 'command' || route === 'file';
    assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), onFilesystem ? ['input.docx', 'input.pdf'] : ['input.docx']);
    return PdfDocument.load(onFilesystem ? await readFuseFile(fs, '/input.pdf') : files.get('/input.pdf')!).getPage(0).evaluateDisplayList();
  } finally {await fs.destroy(); await backing.destroy();}
}

// Recorded LibreOffice WASM 2.7.2 controls: Times New Roman 24pt,
// 150pt cells, exact 100pt rows, 5pt margins. Four lines advance 27.6pt;
// center/bottom move the block by 14.8/29.6pt along the cell width.
for (const route of ['command', 'sync']) for (const direction of ['tbRl', 'btLr', 'tbRlV'])
it(`wraps and aligns all six automatic/explicit controls (${route}, ${direction})`, async () => {
  let firstX = 0;
  for (const [index, alignment] of ['top', 'center', 'bottom'].entries()) {
    const auto = await convert(document(direction, alignment, ['Alpha beta gamma delta']), route);
    const explicit = await convert(document(direction, alignment, ['Alpha', 'beta', 'gamma', 'delta']), route);
    const glyphs = auto.glyphs.filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(''), 'AlphabetagammadeltaControl');
    assert.deepEqual(glyphs.map(({textShow: _textShow, ...glyph}) => glyph), explicit.glyphs.map(({textShow: _textShow, ...glyph}) => glyph), 'automatic wrapping matches explicit lines and preserves the horizontal neighbor');
    assert.deepEqual(auto.paths, explicit.paths, 'table geometry is unchanged');
    const rotated = glyphs.slice(0, -7), sign = direction === 'btLr' ? 1 : -1;
    const xs = [...new Set(rotated.map(g => g.matrix[4]))];
    assert.equal(xs.length, 4);
    if (!index) firstX = xs[0]!;
    for (const [line, x] of xs.entries()) assert.ok(Math.abs(x - firstX - sign * (index * 14.8 + line * 27.6)) < 0.002);
    for (const glyph of rotated) {
      assert.equal(glyph.fontSize, 24);
      assert.deepEqual(glyph.matrix.slice(0, 4), [0, sign, -sign, 0]);
      assert.deepEqual(glyph.clipRect, [54, 625, 204, 715]);
      assert.ok(glyph.matrix[5] >= 625 && glyph.matrix[5] <= 715, 'every glyph origin fits within the inline extent');
    }
  }
});

for (const route of ['command', 'sync']) for (const direction of ['tbRl', 'btLr']) for (const [width, height, top, bottom, left, right, lines] of [
  [170, 150, 7, 13, 9, 3, ['Alpha beta', 'gamma delta']],
  [180, 150, 30, 30, 4, 12, ['Alpha', 'beta', 'gamma', 'delta']],
  [55, 100, 5, 5, 5, 5, ['Alpha', 'beta', 'gamma', 'delta']]
] as const) it(`uses the padded row height and clips block overflow (${route}, ${direction}, ${width}/${height}, ${top}/${bottom})`, async () => {
  for (const alignment of ['top', 'center', 'bottom']) {
    const auto = await convert(document(direction, alignment, ['Alpha beta gamma delta'], width, height, top, bottom, left, right), route);
    const explicit = await convert(document(direction, alignment, [...lines], width, height, top, bottom, left, right), route);
    assert.deepEqual(auto.glyphs.filter(g => g.unicode.trim()).map(({textShow: _textShow, ...glyph}) => glyph), explicit.glyphs.filter(g => g.unicode.trim()).map(({textShow: _textShow, ...glyph}) => glyph));
    const rotated = auto.glyphs.filter(g => g.matrix[0] === 0);
    assert.equal(new Set(rotated.map(g => g.matrix[4])).size, lines.length);
    assert.ok(rotated.every(g => g.fontSize === 24));
    assert.deepEqual(rotated[0]!.clipRect, [54, 720 - height + bottom, 54 + width, 720 - top]);
    if (width === 55) assert.ok(rotated.some(g => g.matrix[4] < 54 || g.matrix[4] > 54 + width), 'overflow remains clipped rather than shrinking or growing the exact row');
  }
});

for (const route of ['file', 'async']) it(`exposes wrapped cell conversion through ${route}`, async () => {
  const display = await convert(document('tbRlV', 'center', ['Alpha beta gamma delta']), route);
  assert.equal(new Set(display.glyphs.filter(g => g.matrix[0] === 0).map(g => g.matrix[4])).size, 4);
});

for (const failure of ['output limit', 'cancel publication']) it(`preserves wrapped source, destination and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('btLr', 'bottom', ['Alpha beta gamma delta']), sentinel = Uint8Array.of(1, 2, 3);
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
