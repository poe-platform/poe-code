import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-pdf-numpages-formats/reference.json" with {type: "json"};

async function convert(input: Uint8Array, mode: "command" | "sync") {
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  if (mode === "sync") {
    const original = new Uint8Array(input), files = new Map([["/input.docx", new Uint8Array(input)]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/output/input.pdf"]);
    return PdfDocument.load(files.get("/output/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem(), original = new Uint8Array(input);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

function check(pdf: PdfDocument, expected: string[][]) {
  assert.equal(pdf.pageCount, expected.length);
  for (const [index, lines] of expected.entries()) {
    const body = pdf.getPage(index).extractText().split("\n").filter(line => line.startsWith("Body ") || line.startsWith("Cell "));
    assert.deepEqual(body, lines);
  }
}

for (const mode of ["command", "sync"] as const) {
  for (const sample of reference.cases) it(`uses recorded section numerals for body/table totals: ${sample.file} (${mode})`, async () => {
    const input = readFileSync(new URL(`./fixtures/${sample.file}`, import.meta.url));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    check(await convert(input, mode), sample.pages);
  });

  for (const kind of ["simple", "complex"]) it(`evaluates all eight recorded NUMPAGES switches in PDF (${kind}, ${mode})`, async () => {
    const pdf = await convert(readFileSync(new URL(`./fixtures/docx-odt-numpages-formats/${kind}.docx`, import.meta.url)), mode);
    assert.equal(pdf.pageCount, 3);
    assert.deepEqual(pdf.getPage(1).extractText().trim().split("\n"), ["default: 3", "roman: iii", "ROMAN: III", "alphabetic: c", "ALPHABETIC: C", "Arabic: 3", "roman-merge: iii", "merge-ROMAN: 3"]);
  });

  for (const table of [false, true]) it(`uses an explicit total format before the section format (${table ? "table" : "body"}, ${mode})`, async () => {
    const fields = ['NUMPAGES', 'NUMPAGES \\* Arabic', 'NUMPAGES \\* ALPHABETIC', 'NUMPAGES \\* MERGEFORMAT \\* ROMAN', 'PAGE', 'PAGE \\* Arabic', 'PAGE \\* ALPHABETIC'].map(instruction => `<w:p><w:fldSimple w:instr="${instruction}"><w:r><w:t>77</w:t></w:r></w:fldSimple></w:p>`).join("");
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${table ? `<w:tbl><w:tr><w:tc>${fields}</w:tc></w:tr></w:tbl>` : fields}<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Second</w:t></w:r></w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Third</w:t></w:r></w:p><w:sectPr><w:pgNumType w:fmt="lowerRoman" w:start="7"/></w:sectPr></w:body></w:document>`)});
    const pdf = await convert(input, mode);
    assert.equal(pdf.pageCount, 3);
    assert.deepEqual(pdf.getPage(0).extractText().trim().split("\n"), ["iii", "3", "C", "iii", "vii", "7", "G"]);
  });
}

for (const route of ["sync", "async", "file"] as const) it(`keeps global totals and local section formats through a PDF page range (${route})`, async () => {
  const sample = reference.cases.find(sample => sample.file.endsWith("mixed-lowerRoman-decimal.docx"))!;
  const input = readFileSync(new URL(`./fixtures/${sample.file}`, import.meta.url)), original = new Uint8Array(input);
  const args = ["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"2-3"}}', "/input.docx"];
  if (route === "file") {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      check(PdfDocument.load(await readFuseFile(fs, "/input.pdf")), sample.pages.slice(1, 3));
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    } finally {await fs.destroy();}
  } else {
    const files = new Map([["/input.docx", new Uint8Array(input)]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    check(PdfDocument.load(files.get("/input.pdf")!), sample.pages.slice(1, 3));
    assert.deepEqual(files.get("/input.docx"), original);
  }
});
