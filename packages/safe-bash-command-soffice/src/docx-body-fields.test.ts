import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import {docxAutoNumInstruction, DocxBodyFields} from "./docx-body-fields.js";

it("retains the default AUTONUM identity for one MERGEFORMAT switch within the instruction bound", () => {
  assert.deepEqual(docxAutoNumInstruction("AUTONUM \\* MERGEFORMAT".padEnd(256)), {sequence: "AutoNr", formulaFromCache: true});
  assert.deepEqual(docxAutoNumInstruction("AUTONUM \\* Arabic"), {sequence: "AutoNr", formulaFromCache: true, numberFormat: "1"});
  for (const instruction of ["AUTONUM \\* MERGEFORMAT".padEnd(257), "AUTONUM \\* MERGEFORMAT \\* ROMAN", "AUTONUM \\* ROMAN \\* MERGEFORMAT", "AUTONUM \\* MERGEFORMAT extra"])
    assert.equal(docxAutoNumInstruction(instruction), undefined);
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (complex: boolean) => complex
  ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PA</w:instrText></w:r><w:r><w:instrText>GE \\* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run("99") + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
  : '<w:fldSimple w:instr=" PAGE ">' + run("99") + '</w:fldSimple>';
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="4000"/></w:sectPr></w:body></w:document>`)});
async function convert(input: Uint8Array, mode: "command" | "sync") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let diagnostic = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
  assert.deepEqual(mode === "sync" ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
  return PdfDocument.load(mode === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
}
for (const mode of ["command", "sync"] as const) {
  it(`evaluates the supplied stale body PAGE field (${mode})`, async () => {
    const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/body-field.docx", import.meta.url))), mode);
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).extractText().trim(), "Body page: 1");
  });
  it(`preserves other fields and literal digits while evaluating an uncached PAGE (${mode})`, async () => {
    const pdf = await convert(document('<w:p><w:fldSimple w:instr="DATE"><w:r><w:rPr><w:b/></w:rPr><w:t>99</w:t></w:r></w:fldSimple>' + run(" page ") + '<w:fldSimple w:instr="PAGE"/>' + run(" tail 99") + '</w:p>'), mode);
    assert.equal(pdf.getPage(0).extractText().trim(), "99 page 1 tail 99");
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs[0]!.fontName, "Carlito-Bold");
  });
  for (const complex of [false, true]) {
    it(`honors section page-number starts in body fields (${mode}, ${complex})`, async () => {
      const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>' + run("Body page: ") + field(complex) + '</w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr>' + run("Body page: ") + field(complex) + '</w:p><w:sectPr><w:pgNumType w:start="99"/></w:sectPr></w:body></w:document>')});
      const pdf = await convert(input, mode);
      assert.equal(pdf.pageCount, 2);
      assert.equal(pdf.getPage(0).extractText().trim(), "Body page: 99");
      assert.equal(pdf.getPage(1).extractText().trim(), "Body page: 100");
    });
    it(`evaluates body table fields on their rendered page (${mode}, ${complex})`, async () => {
      const pdf = await convert(document('<w:p>' + run("First") + '</w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:tbl><w:tr><w:tc><w:p>' + run("Body page: ") + field(complex) + run(" literal 99") + '</w:p></w:tc></w:tr></w:tbl>'), mode);
      assert.equal(pdf.pageCount, 2);
      assert.equal(pdf.getPage(1).extractText().trim(), "Body page: 2 literal 99");
    });
    it(`evaluates body PAGE after explicit pagination and preserves literal 99 (${mode}, ${complex})`, async () => {
      const pdf = await convert(document(Array.from({length: 12}, (_, index) => `<w:p>${index ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ''}${run("Body page: ")}${field(complex)}${run(" literal 99")}</w:p>`).join("")), mode);
      assert.equal(pdf.pageCount, 12);
      for (let page = 0; page < 12; page++) assert.equal(pdf.getPage(page).extractText().trim(), `Body page: ${page + 1} literal 99`);
    });
    it(`evaluates fields on the final page within an automatically split paragraph (${mode}, ${complex})`, async () => {
      const pdf = await convert(document(`<w:p>${Array.from({length: 12}, (_, index) => (index ? '<w:r><w:br/></w:r>' : "") + run("Body page: ") + field(complex)).join("")}</w:p>`), mode);
      assert.ok(pdf.pageCount >= 3);
      for (let page = 0; page < pdf.pageCount; page++) {
        const lines = pdf.getPage(page).extractText().trim().split("\n");
        assert.ok(lines.length > 0);
        for (const line of lines) assert.equal(line.trim(), `Body page: ${page + 1}`);
      }
    });
  }
}

it("keeps a PAGE instruction containing a nested field opaque", async () => {
  const {DocxBodyFields} = await import("./docx-body-fields.js");
  const fields = new DocxBodyFields();
  fields.marker("begin");
  fields.addInstruction("PAGE \\* roman ");
  fields.marker("begin");
  fields.addInstruction("PAGE");
  assert.equal(fields.marker("separate"), false);
  assert.equal(fields.marker("end"), false);
  assert.equal(fields.marker("separate"), false);
  assert.equal(fields.suppress, false);
  assert.equal(fields.numberFormat, undefined);
  fields.marker("end");
  fields.marker("begin");
  fields.addInstruction("PAGE");
  assert.equal(fields.marker("separate"), "PAGE");
  assert.equal(fields.numberFormat, undefined);
});

it("shares case-sensitive PAGE switch parsing with story fields", async () => {
  const {docxPageInstruction} = await import("./docx-body-fields.js");
  assert.deepEqual(docxPageInstruction("page \\* roman \\* MERGEFORMAT"), {field: "PAGE", numberFormat: "lowerRoman"});
  assert.deepEqual(docxPageInstruction("PAGE \\* ROMAN \\* mergeformat"), {field: "PAGE", numberFormat: "upperRoman"});
  assert.deepEqual(docxPageInstruction("PAGE \\* MERGEFORMAT \\* roman"), {field: "PAGE"});
  for (const instruction of ["PAGE \\* Roman", "PAGE \\* roman \\* ROMAN", "PAGE \\* roman junk", "PAGE \\* __proto__", " PAGE " + " ".repeat(256)])
    assert.equal(docxPageInstruction(instruction), undefined, instruction);
});

it("bounds the Arabic case-alias grammar without losing live PAGE identity", async () => {
  const {docxPageInstruction} = await import("./docx-body-fields.js");
  for (const spelling of ["ARABIC", "arabic"]) {
    for (const instruction of [`PAGE \\* ${spelling}`, `page \\* ${spelling} \\* MERGEFORMAT`, `PAGE \\* MERGEFORMAT \\* ${spelling}`])
      assert.deepEqual(docxPageInstruction(instruction), {field: "PAGE"}, instruction);
    for (const instruction of [`PAGE \\* ${spelling} junk`, `PAGE \\* ${spelling} \\* ROMAN`, `PAGE \\* ${spelling} \\* MERGEFORMAT junk`, `PAGE \\* ${spelling}`.padEnd(257)])
      assert.equal(docxPageInstruction(instruction), undefined, instruction);
  }
});

it("keeps uppercase alphabetic PAGE switches case-sensitive and bounded", async () => {
  const {docxPageInstruction} = await import("./docx-body-fields.js");
  for (const instruction of ["PAGE \\* ALPHABETIC", "page \\* ALPHABETIC \\* MERGEFORMAT"])
    assert.deepEqual(docxPageInstruction(instruction), {field: "PAGE", numberFormat: "upperLetter"}, instruction);
  assert.deepEqual(docxPageInstruction("PAGE \\* MERGEFORMAT \\* ALPHABETIC"), {field: "PAGE"});
  for (const instruction of ["PAGE \\* Alphabetic", "PAGE \\* ALPHABETIC junk", "PAGE \\* ALPHABETIC \\* ROMAN", "PAGE \\* ALPHABETIC".padEnd(257)])
    assert.equal(docxPageInstruction(instruction), undefined, instruction);
});

it("preserves the first SEQ numeric switch with bounded MERGEFORMAT recognition", async () => {
  const {docxSequenceInstruction, docxSequenceFormulaInstruction, DocxBodyFields} = await import("./docx-body-fields.js");
  for (const switches of ["", " \\* ARABIC", " \\* MERGEFORMAT", " \\* ARABIC \\* MERGEFORMAT", " \\* MERGEFORMAT \\* ROMAN", " \\* ROMAN \\* MERGEFORMAT"]) {
    const instruction = `SEQ Figure${switches}`.padEnd(256);
    const roman = switches.startsWith(" \\* ROMAN");
    assert.equal(docxSequenceInstruction(instruction), roman ? undefined : "Figure");
    assert.deepEqual(docxSequenceFormulaInstruction(instruction), roman ? {sequence: "Figure", formula: "Figure+1", numberFormat: "I"} : undefined);
    const fields = new DocxBodyFields();
    fields.marker("begin");
    for (const character of instruction) fields.addInstruction(character);
    fields.marker("separate");
    const sequence = fields.document ?? fields.sequenceFormula;
    assert.equal(sequence?.name, "sequence");
    assert.equal(sequence?.name === "sequence" ? sequence.numberFormat : undefined, roman ? "I" : undefined);
  }
});

it("keeps unknown SEQ switches and oversized MERGEFORMAT instructions opaque", async () => {
  const {docxSequenceInstruction, docxSequenceFormulaInstruction, DocxBodyFields} = await import("./docx-body-fields.js");
  for (const instruction of ['SEQ "Figure" \\* MERGEFORMAT', 'SEQ Figure \\* Unknown', 'SEQ Figure \\* MERGEFORMAT \\* Unknown', 'SEQ Figure \\* Unknown \\* MERGEFORMAT', 'SEQ Figure \\* ArabicAlpha \\* MERGEFORMAT', 'SEQ Figure \\* Roman \\* MERGEFORMAT', 'SEQ Figure \\* ROMAN \\* MERGEFORMAT extra', 'SEQ Figure \\* MERGEFORMAT'.padEnd(257), 'SEQ Figure \\* ROMAN \\* MERGEFORMAT'.padEnd(257)]) {
    assert.equal(docxSequenceInstruction(instruction), undefined, instruction);
    assert.equal(docxSequenceFormulaInstruction(instruction), undefined, instruction);
    const fields = new DocxBodyFields();
    fields.marker("begin");
    fields.addInstruction(instruction);
    fields.marker("separate");
    assert.equal(fields.document, undefined, instruction);
    assert.equal(fields.sequenceFormula, undefined, instruction);
  }
});

for (const spelling of ["ARABIC", "Arabic", "arabic"]) it(`recognizes bounded SEQ ${spelling} without changing the first switch or formulas`, async () => {
  const {docxSequenceInstruction, docxSequenceFormulaInstruction, DocxBodyFields} = await import("./docx-body-fields.js");
  for (const switches of [`\\* ${spelling}`, `\\* ${spelling} \\* MERGEFORMAT`, `\\* MERGEFORMAT \\* ${spelling}`]) {
    const instruction = `SEQ Figure ${switches}`.padEnd(256);
    assert.equal(docxSequenceInstruction(instruction), "Figure");
    const fields = new DocxBodyFields();
    fields.marker("begin");
    for (const character of instruction) fields.addInstruction(character);
    fields.marker("separate");
    assert.deepEqual(fields.document, {name: "sequence", id: 0, fixed: false, sequence: "Figure"});
    fields.marker("end");
    assert.equal(fields.document, undefined);
    for (const [switch_, formula] of [["\\c", "Figure"], ["\\r 7", "7"]]) {
      assert.deepEqual(docxSequenceFormulaInstruction(`SEQ Figure ${switch_} ${switches}`), {sequence: "Figure", formula});
    }
    for (const invalid of [instruction + " ", `SEQ "Figure" ${switches}`, `SEQ Figure ${switches} extra`, `SEQ Figure ${switches} \\* Unknown`]) {
      assert.equal(docxSequenceInstruction(invalid), undefined, invalid);
      assert.equal(docxSequenceFormulaInstruction(invalid), undefined, invalid);
      fields.marker("begin");
      fields.addInstruction(invalid);
      fields.marker("separate");
      assert.equal(fields.document, undefined, invalid);
      assert.equal(fields.sequenceFormula, undefined, invalid);
      fields.marker("end");
    }
  }
});

it("retains default AUTONUM Arabic aliases and MERGEFORMAT without an explicit number format", () => {
  for (const spelling of ["ARABIC", "arabic", "MERGEFORMAT"]) {
    const instruction = `AUTONUM \\* ${spelling}`.padEnd(256);
    const expected = {sequence: "AutoNr", formulaFromCache: true};
    assert.deepEqual(docxAutoNumInstruction(instruction), expected);
    const fields = new DocxBodyFields();
    fields.marker("begin", 7);
    for (const character of instruction) fields.addInstruction(character);
    fields.marker("separate");
    assert.deepEqual(fields.autoNumber(), {name: "sequence", id: 7, fixed: false, ...expected});
    fields.marker("end");
    assert.equal(fields.autoNumber(), undefined);
    for (const invalid of [instruction + " ", `AUTONUM \\* ${spelling} extra`, `AUTONUM \\* ${spelling} \\* MERGEFORMAT`, "AUTONUM \\* ArAbIc"]) {
      assert.equal(docxAutoNumInstruction(invalid), undefined, invalid);
      fields.marker("begin");
      fields.addInstruction(invalid);
      fields.marker("separate");
      assert.equal(fields.autoNumber(), undefined, invalid);
      fields.marker("end");
    }
  }
  assert.deepEqual(docxAutoNumInstruction("AUTONUM \\* Arabic"), {sequence: "AutoNr", formulaFromCache: true, numberFormat: "1"});
});

it("retains NUMPAGES numeric switches with the same first-switch and grammar bounds as PAGE", async () => {
  const {docxPageInstruction} = await import("./docx-body-fields.js");
  for (const [spelling, numberFormat] of [["roman", "lowerRoman"], ["ROMAN", "upperRoman"], ["alphabetic", "lowerLetter"], ["ALPHABETIC", "upperLetter"], ["Arabic", "decimal"], ["ARABIC", undefined], ["arabic", undefined]] as const) {
    for (const instruction of [`NUMPAGES \\* ${spelling}`, `numpages \\* ${spelling} \\* MERGEFORMAT`.padEnd(256)])
      assert.deepEqual(docxPageInstruction(instruction), {field: "NUMPAGES", ...(numberFormat ? {numberFormat} : {})}, instruction);
    assert.deepEqual(docxPageInstruction(`NUMPAGES \\* MERGEFORMAT \\* ${spelling}`), {field: "NUMPAGES"});
    for (const instruction of [`NUMPAGES \\* ${spelling} junk`, `NUMPAGES \\* ${spelling} \\* ROMAN`, `NUMPAGES \\* ${spelling} \\* MERGEFORMAT junk`, `NUMPAGES \\* ${spelling}`.padEnd(257)])
      assert.equal(docxPageInstruction(instruction), undefined, instruction);
  }
  for (const instruction of ["NUMPAGES \\* Roman", "NUMPAGES \\* Alphabetic", "NUMPAGES \\* __proto__"])
    assert.equal(docxPageInstruction(instruction), undefined, instruction);
});
