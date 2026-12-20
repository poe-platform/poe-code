import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFDocument, StandardFonts} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, bold = false) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/>${bold ? '<w:b/>' : ''}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function fixture(alignment: string, margins = false, multiline = false) {
  const paragraph = (alignment: string, text: string) => `<w:p><w:pPr><w:jc w:val="${alignment}"/></w:pPr>${run(text, true)}${multiline ? '<w:r><w:br/></w:r>' + run('Second line') : ''}</w:p>`;
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/>${margins ? '<w:tblCellMar><w:left w:w="200" w:type="dxa"/><w:right w:w="300" w:type="dxa"/></w:tblCellMar>' : ''}</w:tblPr><w:tblGrid><w:gridCol w:w="2880"/><w:gridCol w:w="4320"/></w:tblGrid><w:tr><w:tc>${paragraph('left', 'LEFT')}</w:tc><w:tc>${margins ? '<w:tcPr><w:tcMar><w:right w:w="400" w:type="dxa"/></w:tcMar></w:tcPr>' : ''}${paragraph(alignment, 'RIGHT')}${multiline ? paragraph('center', 'Third paragraph') : ''}</w:tc></w:tr></w:tbl><w:sectPr><w:pgMar w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)});
}
async function convert(input: Uint8Array, route: string) {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    const files = new Map([["/input.docx", input]]);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const bytes = route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    return {display: PdfDocument.load(bytes).getPage(0).evaluateDisplayList(), independent: await PDFDocument.load(bytes)};
  } finally {await fs.destroy();}
}
for (const route of ["command", "sync"]) {
  it(`aligns the attached right-cell paragraph (${route})`, async () => {
    const {display} = await convert(new Uint8Array(await readFile(new URL('./fixtures/cell-right-align.docx', import.meta.url))), route);
    const text = display.glyphs.map(g => g.unicode).join('');
    assert.equal(text, 'Cell alignmentLEFTRIGHT');
    // Recorded LibreOffice WASM 2.7.2 origin for this exact fixture; no full-page pixel parity claim.
    assert.ok(Math.abs(display.glyphs[text.indexOf('RIGHT')]!.matrix[4] - 477.15) < 0.002);
    assert.equal(display.glyphs[text.indexOf('LEFT')]!.matrix[4], 90.1);
    for (const glyph of display.glyphs.slice(text.indexOf('LEFT'))) {
      assert.equal(glyph.fontName, 'LiberationSans');
      assert.equal(glyph.fontSize, 11);
      assert.ok(Math.abs(glyph.baselineY - 684.7) < 0.002);
    }
  });
  for (const margins of [false, true]) for (const multiline of [false, true])
  it(`aligns cell lines against one border control (${route}, margins=${margins}, multiline=${multiline})`, async t => {
    const control = (await convert(fixture('left', margins, multiline), route)).display;
    for (const alignment of ['left', 'center', 'right'])
    await t.test(`aligns cell lines within unchanged borders (${route}, ${alignment}, margins=${margins}, multiline=${multiline})`, async () => {
      const {display, independent} = await convert(fixture(alignment, margins, multiline), route);
      assert.deepEqual(display.paths, control.paths);
      const text = display.glyphs.map(g => g.unicode).join('');
      assert.equal(text, multiline ? 'LEFTSecond lineRIGHTSecond lineThird paragraphSecond line' : 'LEFTRIGHT');
      const fonts = new Map(await Promise.all([StandardFonts.Helvetica, StandardFonts.HelveticaBold].map(async name => [name as string, await independent.embedFont(name)] as const)));
      const lines = new Map<number, (typeof display.glyphs)[number][]>();
      for (const glyph of display.glyphs.slice(text.indexOf('RIGHT'))) {
        if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
        lines.get(glyph.baselineY)!.push(glyph);
      }
      assert.equal(lines.size, multiline ? 4 : 1);
      let index = 0;
      for (const line of lines.values()) {
        const width = line.reduce((sum, glyph) => sum + Math.round(fonts.get(glyph.fontName.includes("Bold") ? StandardFonts.HelveticaBold : StandardFonts.Helvetica)!.widthOfTextAtSize(glyph.unicode, 10) * 20) / 20, 0);
        const align = index++ < 2 ? alignment : 'center';
        const left = 234 + (margins ? 10 : 5.4), right = 450 - (margins ? 20 : 5.4);
        const expected = 0.1 + left + (align === 'left' ? 0 : (right - left - width) / (align === 'center' ? 2 : 1));
        assert.ok(Math.abs(line[0]!.matrix[4] - expected) < 0.16, `${line.map(g => g.unicode).join('')}: ${line[0]!.matrix[4]} != ${expected}`);
      }
    });
  });
}
for (const failure of ['output limit', 'cancel publication']) it(`keeps aligned cell output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = fixture('right', true, true), previous = Uint8Array.of(1,2,3);
  try {
    await writeFuseFile(fs, '/input.docx', input); await writeFuseFile(fs, '/input.pdf', previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === 'output limit' ? {maxOutputBytes: 1} : {}}).execute({command: 'soffice', cwd: '/', env: {},
      fs: {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}}, signal: controller.signal,
      ...createCommandArguments(['--convert-to', 'pdf', '/input.docx']), stdin: toByteSource(''), stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, '/input.docx'), input);
    assert.deepEqual(await readFuseFile(fs, '/input.pdf'), previous);
    assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['input.docx', 'input.pdf']);
  } finally {await fs.destroy();}
});

for (const route of ['command', 'sync']) for (const alignment of ['left', 'center', 'right'])
it(`wraps and aligns styled cell text using inherited alignment (${route}, ${alignment})`, async () => {
  const words = 'Alpha café wide words '.repeat(4) + 'Z'.repeat(40);
  const input = createStoredZipArchive({
    'word/document.xml': new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${run(words, true)}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`),
    'word/styles.xml': new TextEncoder().encode(`<w:styles xmlns:w="${ns}"><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:jc w:val="${alignment}"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`)
  });
  const {display, independent} = await convert(input, route);
  const font = await independent.embedFont(StandardFonts.HelveticaBold), lines = new Map<number, (typeof display.glyphs)[number][]>();
  assert.equal(display.glyphs.map(g => g.unicode).join('').split(' ').join(''), words.split(' ').join(''));
  for (const glyph of display.glyphs) {
    if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
    lines.get(glyph.baselineY)!.push(glyph);
  }
  assert.ok(lines.size > 4);
  for (const line of lines.values()) {
    const width = line.reduce((sum, g) => sum + Math.round(font.widthOfTextAtSize(g.unicode, 10) * 20) / 20, 0);
    const inset = 5.4, available = 100 - 2 * inset;
    assert.ok(width <= available + 0.06, `line width ${width}`);
    const expected = 72.1 + inset + (alignment === 'left' ? 0 : (available - width) / (alignment === 'center' ? 2 : 1));
    assert.ok(Math.abs(line[0]!.matrix[4] - expected) < 0.16, `${line[0]!.matrix[4]} != ${expected}`);
  }
});
