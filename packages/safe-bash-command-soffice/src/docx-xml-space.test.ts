import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

// Boundary expectations recorded with LibreOffice WASM 24.8.8.
const cases = [
  ["omitted", "", "", "B"],
  ["default", "", 'xml:space="default"', "B"],
  ["preserve", "", 'xml:space="preserve"', " B "],
  ["inherited", 'xml:space="preserve"', "", " B "],
  ["reset", 'xml:space="preserve"', 'xml:space="default"', "B"]
];
for (const buffered of [false, true]) for (const [name, paragraph, attribute, middle] of cases) for (const format of ["txt", "pdf"]) {
  it(`imports DOCX xml:space ${name} into ${format} (sync=${buffered})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p ${paragraph}><w:r><w:t>Aé</w:t></w:r><w:r><w:rPr><w:color w:val="FF0000"/></w:rPr><w:t ${attribute}> B </w:t></w:r><w:r><w:t>D</w:t></w:r></w:p></w:body></w:document>`)});
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const files = new Map([["/input.docx", input]]);
      const result = buffered ? runSofficeCliSync(["--convert-to", format!, "/input.docx"], files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format!, "/input.docx"]), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); }}});
      assert.equal(result.exitCode, 0);
      const output = buffered ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
      // Keep the buffered importer's existing run-edge behavior unchanged.
      const expectedMiddle = buffered ? " B " : middle;
      if (format === "txt") assert.deepEqual(output, new TextEncoder().encode(`\ufeffAé${expectedMiddle}D\n`));
      else {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.extractText().trim(), `Aé${expectedMiddle}D`);
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
        assert.deepEqual(glyphs.map(g => [g.unicode, g.color.r, g.color.g, g.color.b]),
          [["A", 0, 0, 0], ["é", 0, 0, 0], ["B", 1, 0, 0], ["D", 0, 0, 0]]);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    } finally { await fs.destroy(); }
  });
}

for (const [name, body, expected] of [
  ["paragraph edges", '<w:p><w:r><w:t xml:space="preserve">  A  </w:t></w:r></w:p>', "  A  \n"],
  ["internal spaces and XML edges", '<w:p><w:r><w:t> \t\r\nA  B\t \r\n</w:t></w:r></w:p>', "A  B\n"],
  ["nonbreaking spaces", '<w:p><w:r><w:t> A&#160;</w:t></w:r></w:p>', " A \n"],
  ["decoded XML spaces", '<w:p><w:r><w:t>&#32;A&#x20;</w:t></w:r></w:p>', "A\n"],
  ["authored controls", '<w:p><w:r><w:tab/><w:t> A </w:t><w:tab/><w:t> B </w:t><w:br/><w:t> C </w:t><w:cr/></w:r></w:p>', "\tA\tB\nC\n\n"],
  ["ancestor and sibling scopes", '<w:p xml:space="preserve"><w:r xml:space="default"><w:t> A </w:t><w:t xml:space="preserve"> B </w:t><w:t> C </w:t></w:r><w:r><w:t> D </w:t></w:r></w:p><w:p><w:r><w:t> E </w:t></w:r></w:p>', "A B C D \nE\n"],
  ["unrelated space attribute", '<w:p><w:r><w:t w:space="preserve"> A </w:t></w:r></w:p>', "A\n"],
  ["table runs", '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t><w:t> B </w:t><w:t xml:space="preserve"> C </w:t><w:t>D</w:t></w:r></w:p></w:tc></w:tr></w:tbl>', "AB C D\n"]
]) {
  it(`keeps DOCX whitespace semantics: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "txt", "/input.docx"]), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); }}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.txt"), new TextEncoder().encode("\ufeff" + expected));
    } finally { await fs.destroy(); }
  });
}
