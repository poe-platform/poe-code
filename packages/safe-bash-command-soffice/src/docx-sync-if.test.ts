import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import references from "./fixtures/docx-sync-if/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
const document = (body: string) => createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});

// Recorded actual WASM exports; these are synchronous API regressions.
// Literal controls differ only by removed field wrappers. No live oracle is used.
for (const reference of references.cases) it(`matches recorded synchronous body IF layout: ${reference.name}`, () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-sync-if/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(files.get("/source.docx"), original);
  const pdf = PdfDocument.load(files.get("/output/source.pdf")!);
  const pages = references.layouts[reference.layout as keyof typeof references.layouts];
  assert.equal(pdf.pageCount, pages.length);
  for (const [index, expected] of pages.entries()) {
    const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(page.extractText().trim(), expected.text);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text);
    assert.equal(glyphs.length, expected.x.length);
    for (const [at, glyph] of glyphs.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - expected.x[at]!) < 0.001, `page ${index + 1} glyph ${at} x`);
      assert.ok(Math.abs(glyph.matrix[5] - expected.y) < 0.001, `page ${index + 1} glyph ${at} y`);
      assert.equal(glyph.fontSize, expected.fontSize);
      assert.equal(glyph.fontName?.split("+").at(-1), expected.fontName);
    }
  }
  const txt = runSofficeCliSync(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(txt.exitCode, 0, txt.stderr);
  assert.deepEqual(files.get("/source.txt"), encode("\ufeffDecision: Old result End.\n\nBody page two.\n"));
});

for (const operator of ["<", ">", "<=", ">="] as const) for (const complex of [false, true])
it(`selects each synchronous ${operator} branch once with its first cached run style (${complex})`, () => {
  const condition = operator === ">=" ? "+1e1 >= -2.5" : operator === ">" ? "+1 > -2.5" : `-2.5 ${operator} +1`;
  const body = run("Before ") + field(`IF ${condition} "R&D approved" "Rejected branch" \\* MERGEFORMAT`, run("Old", "<w:b/>") + run(" result", "<w:i/>"), complex)
    + field(`IF ${operator === ">=" ? "-2.5 >= +1e1" : operator === "<=" ? "2 <= 1" : `1 ${operator} 1`} "Wrong" " No"`, run("Other", "<w:i/>"), complex)
    + field(`IF ${condition} "" "Wrong"`, run("Empty"), complex)
    + run(" After", "<w:i/>");
  const input = document(body), files = new Map([["/source.docx", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const page = PdfDocument.load(files.get("/source.pdf")!).getPage(0);
  assert.equal(page.extractText().trim(), "Before R&D approved No After");
  const glyphs = page.evaluateDisplayList().glyphs;
  assert.ok(glyphs.find(glyph => glyph.unicode === "R")!.fontName?.includes("Bold"));
  assert.ok(glyphs.find(glyph => glyph.unicode === "N")!.fontName?.includes("Italic"));
  assert.ok(glyphs.find(glyph => glyph.unicode === "A")!.fontName?.includes("Italic"));
});

for (const operator of ["<", ">", "<=", ">="] as const) for (const complex of [false, true])
it(`bounds synchronous ${operator} instructions and preserves unsupported caches (${complex})`, () => {
  const instruction = `IF ${operator === ">=" ? "1 >= 1" : operator === ">" ? "2 > 1" : `1 ${operator} 2`} "Yes" "No"`.padEnd(256);
  const body = field(instruction, run("Old"), complex)
    + [instruction + " ", 'IF 1 = 2 "Wrong" "Wrong"', 'IF 1e < 2 "Wrong" "Wrong"', 'IF 1 <= nope "Wrong" "Wrong"', 'IF 1e >= 2 "Wrong" "Wrong"', 'IF 2 > > 1 "Wrong" "Wrong"']
      .map(value => field(value, run(" Cache"), complex)).join("") + run(" After");
  const files = new Map([["/source.docx", document(body)]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(files.get("/source.pdf")!).getPage(0).extractText().trim(), "Yes" + " Cache".repeat(6) + " After");
});

for (const condition of ["1 < 2", "2 > 1", "1 <= 2", "2 >= 2"])
it(`preserves an existing synchronous output when PDF filtering fails after ${condition} field layout`, () => {
  const input = document(field(`IF ${condition} "Approved branch" "Rejected branch"`, run("Old"), true));
  const original = input.slice(), saved = encode("previous PDF"), files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
  const result = runSofficeCliSync(["--convert-to", 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"2"}}', "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("PDF PageRange selects no pages"), result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  assert.deepEqual(files.get("/source.pdf"), saved);
  assert.deepEqual([...files.keys()], ["/source.docx", "/source.pdf"]);
});

for (const name of ["le-true-simple", "le-false-complex"]) it(`retains public command IF <= behavior: ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-sync-if/${name}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
    const pages = references.layouts[name === "le-true-simple" ? "approved" : "rejected"];
    assert.equal(pdf.pageCount, pages.length);
    assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), pages.map(page => page.text));
  } finally {await fs.destroy();}
});
