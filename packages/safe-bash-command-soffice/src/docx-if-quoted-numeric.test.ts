import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {docxConditionalInstruction, DocxBodyFields} from "./docx-body-fields.js";
import references from "./fixtures/docx-if-greater-than/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
function document(instruction: string, complex: boolean) {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-if-greater-than/gt-true-${complex ? "complex" : "simple"}.docx`, import.meta.url))));
  const xml = decode(entries.get("word/document.xml")!);
  const previous = complex ? 'IF 2 &gt; 1 "Approved branch" "Rejected branch"' : escape('IF 2 > 1 "Approved branch" "Rejected branch"');
  assert.ok(xml.includes(previous));
  entries.set("word/document.xml", encode(xml.replace(previous, escape(instruction))));
  return createStoredZipArchive(Object.fromEntries(entries));
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// All 28 quoted/control inputs match the existing true/false glyph layouts on
// both pages. Reuse the same document parts and vary only the IF instruction.
// No live reference process, generated PDFs or host-file writes in these tests.
for (const [operator, operands] of [
  ["<", [["1", "2"], ["2", "1"]]],
  [">", [["2", "1"], ["1", "2"]]],
  ["<=", [["2", "2"], ["3", "2"]]],
  [">=", [["2", "2"], ["1", "2"]]]
] as const)
for (const quotes of operator === "<" ? ["left", "right", "both", "none"] : ["both"])
for (const [branch, [left, right]] of operands.entries()) for (const complex of [false, true])
for (const route of ["command", "sync"])
it(`evaluates ${quotes}-quoted ${left} ${operator} ${right} (${complex ? "complex" : "simple"}, ${route})`, async () => {
  const a = quotes === "left" || quotes === "both" ? `"${left}"` : left;
  const b = quotes === "right" || quotes === "both" ? `"${right}"` : right;
  const input = document(`IF ${a} ${operator} ${b} "Approved branch" "Rejected branch"`, complex);
  const original = input.slice(), files = new Map([["/source.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.equal("stderr" in result ? result.stderr : diagnostic, "");
    assert.deepEqual(route === "sync" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/source.pdf")! : await readFuseFile(fs, "/output/source.pdf"));
    const pages = references.layouts[branch === 0 ? "true" : "false"];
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
        assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      }
    }
  } finally {await fs.destroy();}
});

it("normalizes quoted numeric spelling without changing separators, branches or instruction bounds", () => {
  for (const operator of ["<", ">", "<=", ">="]) {
    const instruction = `IF "+2.5E+02"\t${operator}  "-.5e-1" "A \\"quoted\\" > B" "" \\* MERGEFORMAT`.padEnd(256);
    const expected = {condition: `+2.5E+02\t${operator}  -.5e-1`, whenTrue: 'A "quoted" > B', whenFalse: ""};
    assert.deepEqual(docxConditionalInstruction(instruction), expected);
    const fields = new DocxBodyFields();
    fields.marker("begin");
    for (const char of instruction) fields.addInstruction(char);
    fields.marker("separate");
    assert.equal(fields.document?.name, "conditional-text");
    if (fields.document?.name === "conditional-text") assert.deepEqual(fields.document.conditional, expected);
    fields.marker("end");
    assert.equal(fields.document, undefined);
    assert.equal(docxConditionalInstruction(instruction + " "), undefined);
    fields.marker("begin");
    fields.addInstruction(instruction + " ");
    fields.marker("separate");
    assert.equal(fields.document, undefined);
  }
});

it("requires the complete quoted operand to satisfy the existing numeric grammar", () => {
  for (const operand of ["", " ", " 1", "1 ", "1 2", "x", "NaN", "Infinity", "0x10", "+", ".", "1e", "1e+", "1e2.3", "1e2e3", "1..2", "1+2", '1\\"2'])
    for (const condition of [`"${operand}" < 2`, `2 >= "${operand}"`])
      assert.equal(docxConditionalInstruction(`IF ${condition} "Yes" "No"`), undefined, condition);
  for (const instruction of ['IF "1" = "2" "Yes" "No"', 'IF "1" "<" "2" "Yes" "No"', 'IF "1"< 2 "Yes" "No"', 'IF "1 < 2 "Yes" "No"', 'IF "1" < "2" "Yes" "No" extra'])
    assert.equal(docxConditionalInstruction(instruction), undefined, instruction);
});

for (const complex of [false, true]) it(`retains malformed quoted operands as cached PDF text (${complex})`, () => {
  for (const instruction of ['IF "1e+" < "2" "Yes" "No"', 'IF "1" < "two" "Yes" "No"', 'IF "1" = "2" "Yes" "No"', 'IF "1" < "2" "Yes" "No"'.padEnd(257)]) {
    const input = document(instruction, complex), original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/source.pdf")!);
    assert.equal(pdf.pageCount, 2);
    assert.equal(pdf.getPage(0).extractText().trim(), "Decision: Old result End.");
    assert.equal(pdf.getPage(1).extractText().trim(), "Body page two.");
    assert.deepEqual(files.get("/source.docx"), original);
  }
});
