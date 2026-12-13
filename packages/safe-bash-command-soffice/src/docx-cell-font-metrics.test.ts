import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

async function convert(input: Uint8Array, route: string) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 0.051, `${actual} != ${expected}`);
const run = (text: string, family = "Arial", size = 12) => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (content: string, spacing = '', alignment = '') => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" ${spacing}/>${alignment}</w:pPr>${content}</w:p>`;
function fixture(content: string, width = 216, height = '') {
  // Uniform-font controls use 12pt for Normal and runs. Side borders expose
  // row height without introducing top-border clearance into font baselines.
  return createStoredZipArchive({'word/styles.xml': new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:style></w:styles>'), 'word/document.xml': new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblBorders><w:left w:val="single" w:sz="8"/><w:right w:val="single" w:sz="8"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="${width * 20}"/></w:tblGrid><w:tr><w:trPr>${height}</w:trPr><w:tc>${content}</w:tc></w:tr></w:tbl></w:body></w:document>`)});
}
for (const route of ['command', 'sync']) {
  // Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2;
  // top-origin PDF baselines. Keep unrelated table placement out of this check.
  for (const [name, size, first, second] of [['arial12', 12, 83.25, 97.05], ['arial24', 24, 94.55, 122.15], ['times12', 12, 83.2, 97], ['courier12', 12, 82, 95.6]] as const)
    it(`uses recorded DOCX cell font baselines (${route}, ${name})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-cell-font-metrics/docx-cell-metrics-next-${name}.docx`, import.meta.url)));
      const {glyphs, paths} = await convert(input, route);
      const tableTop = Math.max(...paths.flatMap(path => path.segments.flatMap(segment => segment.kind === "rect" ? [segment.y + segment.height] : segment.kind === "move" || segment.kind === "line" ? [segment.y] : [])));
      assert.equal(glyphs.map(g => g.unicode).join(''), 'OneTwoOneTwoAfter table');
      for (const index of [0, 6]) {
        near((route === "command" ? 720 : tableTop) - glyphs[index]!.baselineY, first - 72);
        near((route === "command" ? 720 : tableTop) - glyphs[index + 3]!.baselineY, second - 72);
        assert.ok(glyphs.slice(index, index + 6).every(g => g.fontSize === size));
      }
    });
  for (const alignment of ['', '<w:jc w:val="center"/>'])
    it(`measures mixed-font wrapped lines (${route}, aligned=${!!alignment})`, async () => {
      const display = await convert(fixture(paragraph(run('One ', 'Courier New') + run('Two', 'Arial', 24) + run(' Three'), '', alignment), 100), route);
      const text = display.glyphs.map(g => g.unicode).join('');
      assert.equal(text, 'One TwoThree');
      near(display.glyphs[0]!.baselineY, 720 - 22.55);
      near(display.glyphs[text.indexOf('Three')]!.baselineY, 720 - 27.6 - 11.25);
      assert.equal(display.glyphs[text.indexOf('Two')]!.fontSize, 24);
      assert.equal(display.glyphs[0]!.fontName, 'LiberationMono');
    });
  for (const [spacing, first, advance] of [['', 11.25, 13.8], ['w:line="360"', 11.25, 20.7], ['w:line="480"', 11.25, 27.6], ['w:line="600" w:lineRule="atLeast"', 27.45, 30], ['w:line="100" w:lineRule="atLeast"', 11.25, 13.8], ['w:line="400" w:lineRule="exact"', 16, 20]] as const)
    it(`applies cell paragraph line spacing (${route}, ${spacing})`, async () => {
      const {glyphs} = await convert(fixture(paragraph(run('One</w:t><w:br/><w:t>Two'), spacing)), route);
      assert.equal(glyphs.map(g => g.unicode).join(''), 'OneTwo');
      near(glyphs[0]!.baselineY, 720 - first);
      near(glyphs[3]!.baselineY, 720 - first - advance);
    });
  it(`keeps each cell paragraph's spacing and final descent (${route})`, async () => {
    const first = `<w:p><w:pPr><w:spacing w:before="120" w:after="160" w:line="480"/></w:pPr>${run('One</w:t><w:br/><w:t>Two')}</w:p>`;
    const second = `<w:p><w:pPr><w:spacing w:before="80" w:after="60" w:line="400" w:lineRule="exact"/></w:pPr>${run('Three')}</w:p>`;
    const {glyphs, paths} = await convert(fixture(first + second), route);
    assert.equal(glyphs.map(g => g.unicode).join(''), 'OneTwoThree');
    near(glyphs[0]!.baselineY, 720 - 6 - 11.25);
    near(glyphs[3]!.baselineY, 720 - 6 - 11.25 - 27.6);
    near(glyphs[6]!.baselineY, 720 - 6 - 55.2 - 8 - 16);
    const ys = paths.flatMap(path => path.segments.flatMap(segment => segment.kind === 'move' || segment.kind === 'line' ? [segment.y] : []));
    near(Math.max(...ys) - Math.min(...ys), 92.2);
  });
  it(`combines the tallest ascent and descent from different fonts (${route})`, async () => {
    const {glyphs} = await convert(fixture(paragraph(run('A') + run('B', 'Courier New') + run('</w:t><w:br/><w:t>C'))), route);
    assert.equal(glyphs.map(g => g.unicode).join(''), 'ABC');
    near(glyphs[0]!.baselineY, 720 - 11.25);
    near(glyphs[1]!.baselineY, glyphs[0]!.baselineY);
    near(glyphs[2]!.baselineY, 720 - 14.85 - 11.25);
  });
  for (const [rule, authored, expected] of [['exact', 20, 20], ['atLeast', 20, 55.2], ['atLeast', 80, 80]] as const)
    it(`feeds font height into rows while preserving ${rule} ${authored} (${route})`, async () => {
      const {paths} = await convert(fixture(paragraph(run('One</w:t><w:br/><w:t>Two', 'Arial', 24)), 216, `<w:trHeight w:val="${authored * 20}" w:hRule="${rule}"/>`), route);
      const ys = paths.flatMap(path => path.segments.flatMap(segment => segment.kind === 'move' || segment.kind === 'line' ? [segment.y] : []));
      near(Math.max(...ys) - Math.min(...ys), expected);
    });
}
