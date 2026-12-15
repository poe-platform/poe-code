import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

for (const margin of [1440, 2160]) for (const alignment of ["left", "center", "right"]) for (const indent of [0, 360, -360]) {
  it(`positions a ${alignment} table with margin ${margin} and indent ${indent}`, async () => {
    const input = createStoredZipArchive({
      "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
        <w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="2880"/><w:tblLayout w:type="fixed"/><w:jc w:val="${alignment}"/><w:tblInd w:type="dxa" w:w="${indent}"/></w:tblPr>
        <w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="1440"/></w:tblGrid>
        <w:tr>${["LEFT", "RIGHT"].map(text => `<w:tc><w:tcPr><w:shd w:fill="FF0000"/></w:tcPr><w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr></w:tbl>
        <w:p><w:r><w:t>AFTER</w:t></w:r></w:p>
        <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="${margin}" w:right="${margin}" w:top="1440" w:bottom="1440"/></w:sectPr>
      </w:body></w:document>`)
    });
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const display = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
    const left = margin / 20 + (alignment === "center" ? (612 - margin / 10 - 144) / 2 : alignment === "right" ? 612 - margin / 10 - 144 : indent / 20);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "LEFTRIGHTAFTER");
    assert.equal(display.glyphs[0]!.matrix[4], left + 5.5);
    assert.equal(display.glyphs[4]!.matrix[4], left + 77.5);
    assert.equal(display.glyphs[9]!.matrix[4], margin / 20 + 0.1);
    assert.ok(display.paths.some(path => path.segments.some(segment => segment.kind === "rect" && segment.x === left + 72 && segment.width === 72)));
    assert.ok(display.paths.some(path => path.segments.some(segment => segment.kind === "rect" && segment.x === left && segment.width === 72)));
  });
}
