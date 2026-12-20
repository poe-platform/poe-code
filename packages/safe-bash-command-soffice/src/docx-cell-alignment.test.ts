import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFDocument} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import measurements from "./fixtures/docx-cell-alignment/metrics.json" with {type: "json"};

// Complete OOXML inputs make the exact alignment controls loadable by WASM.
// Keep Arial 10pt explicit and disable kerning: shaping is a separate contract.
const packageParts = {
  'word/styles.xml': new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>'),
  'word/settings.xml': new TextEncoder().encode('<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>'),
  'word/_rels/document.xml.rels': new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
  "[Content_Types].xml": new TextEncoder().encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>'),
  "_rels/.rels": new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
};
const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, bold = false) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="20"/><w:kern w:val="0"/>${bold ? '<w:b/>' : ''}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function fixture(alignment: string, margins = false, multiline = false) {
  const paragraph = (alignment: string, text: string) => `<w:p><w:pPr><w:jc w:val="${alignment}"/></w:pPr>${run(text, true)}${multiline ? '<w:r><w:br/></w:r>' + run('Second line') : ''}</w:p>`;
  return createStoredZipArchive({...packageParts, "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:tblW w:w="7200" w:type="dxa"/><w:tblLayout w:type="fixed"/>${margins ? '<w:tblCellMar><w:left w:w="200" w:type="dxa"/><w:right w:w="300" w:type="dxa"/></w:tblCellMar>' : ''}</w:tblPr><w:tblGrid><w:gridCol w:w="2880"/><w:gridCol w:w="4320"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="2880" w:type="dxa"/></w:tcPr>${paragraph('left', 'LEFT')}</w:tc><w:tc><w:tcPr><w:tcW w:w="4320" w:type="dxa"/>${margins ? '<w:tcMar><w:right w:w="400" w:type="dxa"/></w:tcMar>' : ''}</w:tcPr>${paragraph(alignment, 'RIGHT')}${multiline ? paragraph('center', 'Third paragraph') : ''}</w:tc></w:tr></w:tbl><w:sectPr><w:pgMar w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)});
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
// Line origins are recorded Writer layout coordinates. Font-dictionary widths
// describe PDF paint advances, which must not be reused as alignment widths.
function assertRecorded(input: Uint8Array, {display, independent}: Awaited<ReturnType<typeof convert>>, sample: typeof measurements.samples[number]) {
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  assert.equal(independent.getPageCount(), 1);
  const {width, height} = independent.getPage(0).getSize();
  assert.deepEqual([width, height], sample.page);
  assert.equal(display.glyphs.map(g => g.unicode).join(''), sample.lines.map(line => line.text).join(''));
  let offset = 0;
  for (const line of sample.lines) {
    const widths: Record<string, number> = measurements.fonts[line.font as keyof typeof measurements.fonts];
    let x = line.origin[0]!;
    for (const character of line.text) {
      const glyph = display.glyphs[offset++]!;
      assert.equal(glyph.fontName.replace('-Regular', ''), line.font);
      assert.equal(glyph.fontSize, line.size);
      assert.ok(Math.abs(glyph.matrix[4] - x) < 0.002, `${line.text}: ${glyph.matrix[4]} != ${x}`);
      assert.ok(Math.abs(height - glyph.baselineY - line.origin[1]!) < 0.002, `${line.text}: baseline`);
      const advance = widths[character]! * line.size / 1000;
      assert.ok(Math.abs(glyph.advanceWidth - advance) < 0.002, `${character}: paint advance`);
      x += advance;
    }
  }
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
      const input = fixture(alignment, margins, multiline), converted = await convert(input, route);
      const {display} = converted;
      assert.deepEqual(display.paths, control.paths);
      const sample = measurements.samples.find(sample => sample.name === `cell-${alignment}-${margins}-${multiline}`)!;
      assertRecorded(input, converted, sample);
      const text = display.glyphs.map(g => g.unicode).join('');
      assert.equal(text, multiline ? 'LEFTSecond lineRIGHTSecond lineThird paragraphSecond line' : 'LEFTRIGHT');
      assert.equal(new Set(display.glyphs.slice(text.indexOf('RIGHT')).map(g => g.baselineY)).size, multiline ? 4 : 1);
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
  const input = createStoredZipArchive({...packageParts,
    'word/document.xml': new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:tblW w:w="2000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${run(words, true)}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`),
    'word/styles.xml': new TextEncoder().encode(`<w:styles xmlns:w="${ns}"><w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:pPr><w:jc w:val="${alignment}"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`)
  });
  const converted = await convert(input, route), {display} = converted;
  const sample = measurements.samples.find(sample => sample.name === `wrap-${alignment}`)!;
  assertRecorded(input, converted, sample);
  assert.equal(display.glyphs.map(g => g.unicode).join('').split(' ').join(''), words.split(' ').join(''));
  const lines = new Map<number, (typeof display.glyphs)[number][]>();
  for (const glyph of display.glyphs) {
    if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
    lines.get(glyph.baselineY)!.push(glyph);
  }
  assert.equal(lines.size, 9);
  for (const line of lines.values()) {
    const width = line.reduce((sum, glyph) => sum + glyph.advanceWidth, 0);
    const left = 72.1 + 5.4, available = 100 - 2 * 5.4;
    assert.ok(width <= available + 0.002, `painted line width ${width}`);
    assert.ok(line[0]!.matrix[4] >= left);
  }
});
