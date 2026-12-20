import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import references from "./fixtures/docx-sync-formula-portions/wasm.json" with {type: "json"};

// Actual @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0.
// Arithmetic fields retain cache 77. Removing only the field wrappers gives
// literal controls with different portion origins. No live oracle runs here.
for (const sample of references) for (const route of ["sync", "command"] as const)
it(`preserves recorded arithmetic portions and literal controls (${sample.name}, ${route})`, async () => {
  const input = readFileSync(new URL(`./fixtures/docx-sync-formula-portions/${sample.name}.docx`, import.meta.url));
  const original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const argv = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let bytes: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.docx", new Uint8Array(input)]]);
    const result = runSofficeCliSync(argv, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), new Uint8Array(original));
    bytes = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(argv), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(value) {stderr += new TextDecoder().decode(value);}}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(original));
      bytes = await readFuseFile(fs, "/output/input.pdf");
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, sample.pages.length);
  for (const [index, expected] of sample.pages.entries()) {
    const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
    assert.equal(page.width, expected.width); assert.equal(page.height, expected.height);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text);
    assert.equal(glyphs.length, expected.x.length);
    for (const [at, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName.split("+").at(-1), expected.font);
      assert.equal(glyph.fontSize, expected.size);
      assert.ok(Math.abs(glyph.baselineY - expected.baselineY) < 0.0001);
      assert.ok(Math.abs(glyph.matrix[4] - expected.x[at]!) < 0.0001,
        `page ${index + 1}, glyph ${at}: x ${glyph.matrix[4]} vs WASM ${expected.x[at]}`);
    }
  }
});

const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function field(cache: string, complex: boolean, instruction = "= 1 + 2") {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${instruction}">${cache}</w:fldSimple>`;
}
function syncGlyphs(body: string) {
  const parts = readZipArchiveEntries(readFileSync(new URL("./fixtures/docx-sync-formula-portions/basic-simple.docx", import.meta.url)));
  parts.set("word/document.xml", new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("Answer: ")}${body}${run(" End.")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`));
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  return PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
}

// Derived controls exercise the same completed-portion rules, without a live oracle.
for (const complex of [false, true]) {
  it(`keeps split arithmetic caches as one portion with final formatting (${complex})`, () => {
    const glyphs = syncGlyphs(field(run("7", '<w:b/><w:sz w:val="36"/>') + run("7"), complex));
    const expected = references[0]!.pages[0]!;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text);
    for (const [at, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName, "LiberationSans");
      assert.ok(Math.abs(glyph.matrix[4] - expected.x[at]!) < 0.0001);
    }
  });
  it(`keeps adjacent arithmetic fields as separate portions (${complex})`, () => {
    const glyphs = syncGlyphs(field(run("7"), complex) + field(run("7"), complex));
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Answer: 77 End.");
    for (const [at, x] of [[8, 136.8], [9, 143.45], [10, 150.1]])
      assert.ok(Math.abs(glyphs[at!]!.matrix[4] - x!) < 0.0001);
  });
  it(`bounds arithmetic instructions and leaves unsupported caches opaque (${complex})`, () => {
    const bounded = syncGlyphs(field(run("77"), complex, "= 1 + 2".padEnd(256)));
    assert.ok(Math.abs(bounded[8]!.matrix[4] - 136.8) < 0.0001);
    for (const instruction of ["= 1 + 2".padEnd(257), "= 1 +", "= 1e + 2"])
      assert.deepEqual(syncGlyphs(field(run("77"), complex, instruction)).map(g => g.matrix[4]),
        syncGlyphs(run("7") + run("7")).map(g => g.matrix[4]));
  });
}

it("takes complex arithmetic cache formatting from its closing marker", () => {
  const glyphs = syncGlyphs(field(run("77", '<w:b/><w:sz w:val="36"/>'), true));
  for (const [at, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName, "LiberationSans"); assert.equal(glyph.fontSize, 12);
    assert.ok(Math.abs(glyph.matrix[4] - references[0]!.pages[0]!.x[at]!) < 0.0001);
  }
});

it("keeps complex field and suffix boundaries within a single XML run", () => {
  const glyphs = syncGlyphs('<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:fldChar w:fldCharType="begin"/><w:instrText>= 1 + 2</w:instrText><w:fldChar w:fldCharType="separate"/><w:t>77</w:t><w:fldChar w:fldCharType="end"/><w:t>X</w:t></w:r>');
  assert.equal(glyphs.map(g => g.unicode).join(""), "Answer: 77X End.");
  for (const [at, x] of [[8, 136.8], [9, 143.472], [10, 150.15]])
    assert.ok(Math.abs(glyphs[at!]!.matrix[4] - x!) < 0.0001);
});

it("preserves existing synchronous output when PDF filtering fails after arithmetic layout", () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-sync-formula-portions/basic-complex.docx", import.meta.url)));
  const original = input.slice(), saved = new TextEncoder().encode("previous PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", saved]]);
  const result = runSofficeCliSync(["--convert-to", 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"3"}}', "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("PDF PageRange selects no pages"), result.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(files.get("/input.pdf"), saved);
  assert.deepEqual([...files.keys()], ["/input.docx", "/input.pdf"]);
});
