import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const paragraph = (text: string) => `<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
function fixture(height: number | undefined, padding = false, multiple = false, alignment = true) {
  const cells = ['top', 'center', 'bottom', undefined].map((value, index) => `<w:tc><w:tcPr>${value && alignment ? `<w:vAlign w:val="${value}"/>` : ''}${padding && index === 2 ? '<w:tcMar><w:top w:w="80"/><w:bottom w:w="200"/></w:tcMar>' : ''}</w:tcPr>${paragraph(String(index))}${multiple && index === 0 ? paragraph('extra') + paragraph('last') : ''}</w:tc>`).join('');
  return createStoredZipArchive({'word/document.xml': new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr>${padding ? '<w:tblCellMar><w:top w:w="160"/><w:bottom w:w="240"/></w:tblCellMar>' : ''}</w:tblPr><w:tr><w:trPr>${height === undefined ? '' : `<w:trHeight w:val="${height * 20}" w:hRule="exact"/>`}</w:trPr>${cells}</w:tr></w:tbl>${paragraph('after')}</w:body></w:document>`)});
}
async function convert(input: Uint8Array, route: string) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([['/input.docx', input]]);
  try {
    await writeFuseFile(fs, '/input.docx', input);
    const args = ['--headless', '--convert-to', 'pdf', '/input.docx'];
    let stderr = '';
    const result = route === 'sync' ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: 'soffice', cwd: '/', env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(''), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, 'stderr' in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, '/input.docx'), original);
    return PdfDocument.load(route === 'sync' ? files.get('/input.pdf')! : await readFuseFile(fs, '/input.pdf')).getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
for (const route of ['command', 'sync']) {
  it(`bottom-aligns the attached fixed-height cell (${route})`, async () => {
    const display = await convert(new Uint8Array(await readFile(new URL('./fixtures/cell-bottom-only.docx', import.meta.url))), route);
    const text = display.glyphs.map(g => g.unicode).join('');
    const top = display.glyphs[text.indexOf('TOP')]!, bottom = display.glyphs[text.indexOf('BOTTOM')]!;
    // Horizontal strokes sit half their width inside the row boundary;
    // vertical corner extensions must not contribute to the row height.
    const borderY = display.paths.flatMap(path => {
      const [start, end] = path.segments;
      return start?.kind === 'move' && end?.kind === 'line' && start.y === end.y
        ? [start.y + path.strokeWidth / 2] : [];
    });
    const frame = {y: Math.min(...borderY), height: Math.max(...borderY) - Math.min(...borderY)};
    assert.equal(frame.height, 72);
    assert.equal(top.fontSize, 11);
    assert.equal(top.baselineY, frame.y + frame.height - 10.3 - 0.5);
    assert.equal(bottom.fontSize, 11);
    // TableGrid supplies single spacing and zero paragraph-after spacing:
    // the 12.65pt line leaves 2.35pt below its 10.3pt baseline.
    assert.equal(bottom.baselineY, frame.y + 12.65 - 10.3);
  });
  for (const height of [72, undefined, 12]) for (const padding of [false, true]) for (const multiple of [false, true])
  it(`positions cell content without resizing rows (${route}, height=${height}, padding=${padding}, multiple=${multiple})`, async () => {
    const display = await convert(fixture(height, padding, multiple), route), control = await convert(fixture(height, padding, multiple, false), route);
    assert.deepEqual(display.paths, control.paths, 'vertical alignment must not change row geometry');
    const baseline = (text: string) => display.glyphs[display.glyphs.map(g => g.unicode).join('').indexOf(text)]!.baselineY;
    const top = padding ? 8 : 0, bottom = padding ? 12 : 0;
    const actualHeight = height ?? ((multiple ? 34.5 : 11.5) + top + bottom);
    assert.equal(baseline('0'), 720 - top - 9.4);
    assert.equal(baseline('3'), baseline('0'), 'omitted alignment defaults to top');
    assert.equal(baseline('1'), 720 - top - 9.4 - Math.max(0, actualHeight - top - bottom - 11.5) / 2);
    // Collapsed rows share the largest padding on each vertical edge.
    const cellTop = top, cellBottom = bottom;
    assert.equal(baseline('2'), 720 - cellTop - 9.4 - Math.max(0, actualHeight - cellTop - cellBottom - 11.5));
    if (multiple) assert.equal(baseline('last'), baseline('0') - 23);
  });
}

for (const route of ['command', 'sync']) for (const alignment of ['top', 'center', 'bottom'])
it(`aligns the entire multiline cell as one block (${route}, ${alignment})`, async () => {
  const document = (value: string) => createStoredZipArchive({'word/document.xml': new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:trPr><w:trHeight w:val="2000" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:vAlign w:val="${value}"/></w:tcPr>${paragraph('first')}${paragraph('second')}${paragraph('third')}</w:tc></w:tr></w:tbl></w:body></w:document>`)});
  const display = await convert(document(alignment), route), control = await convert(document('top'), route);
  assert.deepEqual(display.paths, control.paths);
  assert.equal(display.glyphs.map(g => g.unicode).join(''), 'firstsecondthird');
  const shift = alignment === 'bottom' ? 65.5 : alignment === 'center' ? 32.75 : 0;
  for (const [index, glyph] of display.glyphs.entries()) assert.equal(glyph.baselineY, control.glyphs[index]!.baselineY - shift);
});

for (const failure of ['output limit', 'cancel publication']) it(`preserves vertically aligned source and destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = fixture(72, true, true), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, '/input.docx', input); await writeFuseFile(fs, '/input.pdf', previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === 'output limit' ? {maxOutputBytes: 1} : {}}).execute({command: 'soffice', cwd: '/', env: {},
      fs: {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}}, signal: controller.signal,
      ...createCommandArguments(['--convert-to', 'pdf', '/input.docx']), stdin: toByteSource(''), stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, '/input.docx'), input);
    assert.deepEqual(await readFuseFile(fs, '/input.pdf'), previous);
  } finally {await fs.destroy();}
});

it('bottom-aligns plain cell text to a row sized by neighboring paragraphs', async () => {
  const p = (text: string) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const input = createStoredZipArchive({'word/document.xml': new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc>${p('FIRST')}${p('SECOND')}${p('LAST')}</w:tc><w:tc><w:tcPr><w:vAlign w:val="bottom"/></w:tcPr>${p('BOTTOM')}</w:tc></w:tr></w:tbl></w:body></w:document>`)});
  const display = await convert(input, 'command'), text = display.glyphs.map(g => g.unicode).join('');
  assert.equal(text, 'FIRSTSECONDLASTBOTTOM');
  assert.equal(display.glyphs[text.indexOf('BOTTOM')]!.baselineY, display.glyphs[text.indexOf('LAST')]!.baselineY);
  assert.equal(display.glyphs[0]!.baselineY - display.glyphs[text.indexOf('BOTTOM')]!.baselineY, 23);
});
