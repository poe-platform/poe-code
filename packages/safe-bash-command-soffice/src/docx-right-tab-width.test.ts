import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {nextDocxTab} from "./docx-tab-stops.js";
import reference from "./fixtures/docx-right-tab-width.json" with {type: "json"};

// Right and center anchors: recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0 (LibreOfficeDev 24.8.8.0.0).
// Writer core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1,
// sw/source/core/text/txttab.cxx:515-519,551,557-564 uses integer portion widths/gaps
// and integer division for centered half-allocation. RTL origins match the
// recorded reference; other left coordinates retain the pre-fix measurements.
// Shaped interior paint is covered separately by
// docx-shaped-paint.test.ts; it must not enter tab width or half-allocation.
for (const mode of ["sync", "command"] as const)
for (const sample of reference)
for (const alignment of ["left", "center", "right"] as const)
test(`Word body ${alignment} tab width: ${sample.prefix}, ${sample.size}pt (${mode})`, async () => {
  const {prefix, size} = sample;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:bidi w:val="0"/><w:jc w:val="left"/><w:tabs><w:tab w:val="${alignment}" w:pos="2400"/></w:tabs></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"/><w:sz w:val="${size * 2}"/><w:szCs w:val="${size * 2}"/></w:rPr><w:t>${prefix}</w:t><w:tab/><w:t>One two</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(glyphs.map(g => g.unicode).join(""), prefix + "One two");
    const anchor = alignment === "left" ? sample.leftGlyphs[1]!.x : sample[alignment];
    for (const [index, glyph] of glyphs.entries()) {
      const recorded = sample.leftGlyphs[index]!;
      const x = index ? anchor + recorded.x - sample.leftGlyphs[1]!.x : recorded.x;
      if (index < 2 || prefix === "X") assert.ok(Math.abs(glyph.matrix[4] - x) < 0.001, `${glyph.unicode}: x=${glyph.matrix[4]}, expected ${x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - recorded.y) < 0.001);
      assert.equal(glyph.fontSize, size);
      assert.equal(glyph.fontName.split("+").at(-1), recorded.font);
    }
  } finally {await fs.destroy();}
});

for (const alignment of ["left", "right", "center", "decimal"] as const)
test(`shared tab hosts retain fractional ${alignment} widths`, () => {
  const stops = [{position: 120, alignment}];
  const width = 40.965332, decimal = 12.345;
  const expected = alignment === "left" ? 120 : alignment === "right" ? 120 - width
    : alignment === "center" ? 120 - width / 2 : 120 - decimal;
  assert.equal(nextDocxTab(stops, 10, 468, width, decimal), expected);
  const wordExpected = alignment === "right" ? 79.05 : alignment === "center" ? 99.55 : expected;
  assert.equal(nextDocxTab(stops, 10, 468, width, decimal, 36, true), wordExpected);
  assert.equal(nextDocxTab(stops, 100, 468, width, decimal, 36, true), Math.max(100, wordExpected));
});

for (const width of [40.965332, 44.689453])
test(`rounded right spans advance past their previous stop (${width})`, () => {
  const stops = [{position: 120, alignment: "right" as const}, {position: 240, alignment: "left" as const}];
  const start = nextDocxTab(stops, 10, 468, width, width, 36, true);
  assert.equal(nextDocxTab(stops, start + width, 468, 20, 20, 36, true), 240);
  assert.equal(nextDocxTab(stops.slice(0, 1), start + width, 468, 20, 20, 120, true), 240);
});

test("nearby left and center stops retain their fractional cursors", () => {
  for (const alignment of ["left", "center", "decimal"] as const)
    assert.equal(nextDocxTab([{position: 120, alignment}], 119.99, 468, 0, 0, 36, true), 120);
  assert.equal(nextDocxTab([], 119.99, 468, 0, 0, 120, true), 120);
});

// Rounded span widths 819 and 670 twips exercise odd and even integer halves.
for (const [width, expected] of [[40.965332, 99.55], [33.51709, 103.25]] as const)
test(`Word body center tabs allocate a whole-twip half (${width})`, () => {
  const stops = [{position: 120, alignment: "center" as const}];
  assert.equal(nextDocxTab(stops, 10, 468, width, width, 36, true), expected);
  assert.equal(nextDocxTab(stops, 110, 468, width, width, 36, true), 110);
  assert.equal(nextDocxTab(stops, 10, 100, width, width, 36, true), expected - 20);
  assert.equal(nextDocxTab(stops, 10, 468, 0, 0, 36, true), 120);
});
