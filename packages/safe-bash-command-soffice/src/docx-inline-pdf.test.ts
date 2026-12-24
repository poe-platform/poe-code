import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const runs = [
  ["", "  Plain ", "Carlito-Regular"],
  ["<w:b/>", "Bold", "Carlito-Bold"],
  ["<w:i/>", "Italic", "Carlito-Italic"],
  ["<w:b/><w:i/>", "Both café € ", "Carlito-BoldItalic"],
  ...["false", "0", "off"].map(value => [`<w:b w:val="${value}"/><w:i w:val="${value}"/>`, "Reset ", "Carlito-Regular"]),
  ...["true", "1", "on"].map(value => [`<w:b w:val="${value}"/><w:i w:val="${value}"/>`, "Enabled ", "Carlito-BoldItalic"]),
  ["<w:i/>", "wrapped ".repeat(25), "Carlito-Italic"],
  ["", "end", "Carlito-Regular"]
];
for (const plain of [false, true])
for (const overflow of [false, true])
it(`preserves DOCX inline PDF glyphs and layout (plain=${plain}, overflow=${overflow})`, async () => {
  const paragraph = runs.map(([properties, text]) => `<w:r><w:rPr>${plain ? "" : properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  const prefix = '<w:p><w:r><w:t>Filler</w:t></w:r></w:p>'.repeat(overflow ? 48 : 0);
  const input = createStoredZipArchive({ "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${prefix}<w:p/>` +
    `<w:p><w:r><w:br/></w:r>${paragraph}<w:r><w:br/><w:br/><w:t>Tail</w:t><w:cr/></w:r></w:p><w:p/><w:p><w:r><w:t>Last</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="1440" w:bottom="1080"/></w:sectPr></w:body></w:document>`) });
  let reference: {text: string; font: string; size: number; matrix: number[]}[][] | undefined;
  for (const mode of ["async", "command", "sync"] as const) {
    const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/doc.docx", input);
    const args = ["--convert-to", "pdf", "/doc.docx"];
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0, mode);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
    assert.equal(pdf.pageCount, overflow ? 2 : 1, mode);
    const pages = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs);
    const glyphs = pages.flat().filter(glyph => glyph.unicode.trim());
    const expected = [
      ...Array.from("Filler".repeat(overflow ? 48 : 0), char => [char, "Carlito-Regular"]),
      ...runs.flatMap(([, text, font]) => Array.from(text!).filter(char => char.trim()).map(char => [char, plain ? "Carlito-Regular" : font])),
      ...Array.from("TailLast", char => [char, "Carlito-Regular"])
    ];
    assert.deepEqual(glyphs.map(glyph => [glyph.unicode, glyph.fontName]), expected, mode);
    assert.ok(glyphs.every(glyph => glyph.fontSize === 11), mode);
    // Native Calibri: two preserved leading spaces after the manual break.
    assert.ok(Math.abs(glyphs.find(glyph => glyph.unicode === "P")!.matrix[4] - 59.072) < 0.05, mode);
    const positions = pages.map(page => page.filter(glyph => glyph.unicode.trim()).map(glyph => ({
      text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize,
      matrix: glyph.matrix.map(value => Number(value.toFixed(5)))
    })));
    // Font-width rounding differs across PDF encoders; retain visible glyphs,
    // transforms and line breaks within one CSS pixel horizontally.
    if (reference) {
      assert.deepEqual(positions.map(page => page.map(({matrix: ignoredMatrix, ...glyph}) => glyph)), reference.map(page => page.map(({matrix: ignoredMatrix, ...glyph}) => glyph)), mode);
      for (const [pageIndex, page] of positions.entries()) for (const [index, glyph] of page.entries())
        for (const [coordinate, value] of glyph.matrix.entries())
          assert.ok(Math.abs(value - reference[pageIndex]![index]!.matrix[coordinate]!) < (coordinate === 4 ? 0.75 : 0.002), mode);
    }
    else reference = positions;
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
  }
});

for (const boundary of ["image", "page"] as const)
for (const mode of ["sync", "async", "command"] as const)
it(`preserves DOCX inline fonts around ${boundary} boundaries (${mode})`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const middle = boundary === "page" ? '<w:br w:type="page"/>' : '<w:drawing><wp:extent cx="914400" cy="914400"/><a:blip r:embed="image"/></w:drawing>';
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="wp" xmlns:a="a" xmlns:r="r"><w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Before</w:t></w:r><w:r>${middle}</w:r><w:r><w:rPr><w:i/></w:rPr><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="1440" w:bottom="1080"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})
  });
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--convert-to", "pdf", "/doc.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  assert.equal(pdf.pageCount, boundary === "page" ? 2 : 1);
  const pages = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
  assert.deepEqual(pages.flatMap(page => page.glyphs).flatMap(glyph => Array.from(glyph.unicode, character => [character, glyph.fontName, glyph.fontSize])), [
    ...Array.from("Before", char => [char, "Carlito-Bold", 11]),
    ...Array.from("After", char => [char, "Carlito-Italic", 11])
  ]);
  assert.equal(pages.flatMap(page => page.images).length, boundary === "image" ? 1 : 0);
  const before = pages[0]!.glyphs[0]!, after = pages.at(-1)!.glyphs.at(-1)!;
  assert.ok(Math.abs(before.baselineY - 709.3) < 0.002);
  if (boundary === "page") assert.ok(Math.abs(after.baselineY - before.baselineY) < 0.002);
  else assert.ok(after.baselineY < pages[0]!.images[0]!.matrix[5]!);
});

for (const mode of ["sync", "async", "command"] as const)
it(`preserves explicit Unicode advances across DOCX font transitions (${mode})`, async () => {
  // Native LibreOffice WASM 2.7.2 run origins; allow two 1/20pt device units across the mixed font portions.
  const runs = [
    ["", "café € ", "Carlito-Regular", 54.1],
    ["<w:b/>", "naïve ", "Carlito-Bold", 82.95],
    ["<w:i/>", "€ café ", "Carlito-Italic", 110.1],
    ["<w:b/><w:i/>", "élève", "Carlito-BoldItalic", 139.25],
    ["", " END", "Carlito-Regular", 163.25]
  ] as const;
  const paragraph = runs.map(([properties, text]) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${paragraph}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="1440" w:bottom="1080"/></w:sectPr></w:body></w:document>`)});
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--convert-to", "pdf", "/doc.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), runs.map(run => run[1]).join(""));
  let offset = 0;
  for (const [, text, name, x] of runs) {
    assert.ok(Math.abs(glyphs[offset]!.matrix[4] - x) < 0.1);
    assert.ok(glyphs.slice(offset, offset + text.length).every(glyph => (!glyph.unicode.trim() || glyph.fontName === name) && glyph.fontSize === 11));
    offset += text.length;
  }

});
