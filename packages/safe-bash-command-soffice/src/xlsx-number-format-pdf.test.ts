import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli} from "./index.js";
import {xlsxMetadata} from "./xlsx-parts.js";

for (const explicit of [false, true]) for (const route of ["command", "sdk"]) {
  it(`exports XLSX date formats to PDF (${route}, explicit=${explicit})`, async () => {
    const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const input = createStoredZipArchive(Object.fromEntries(Object.entries({
      ...xlsxMetadata("Dates"),
      "xl/styles.xml": `<styleSheet xmlns="${ns}">${explicit ? '<numFmts><numFmt numFmtId="14" formatCode="yyyy-mm-dd"/></numFmts>' : ""}<cellXfs><xf numFmtId="14"/></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><cols><col min="1" max="1" width="20" customWidth="1"/></cols><sheetData><row r="1"><c r="A1"><v>32874</v></c></row><row r="3"><c r="A3"><f>A1</f><v>32874</v></c></row></sheetData></worksheet>`
    }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
    const files = new Map([["/input.xlsx", input], ["/input.pdf", new TextEncoder().encode("old destination")]]);
    const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
    if (route === "command") {
      const fs = createMemoryFuseFileSystem();
      for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      for (const path of files.keys()) files.set(path, await readFuseFile(fs, path));
    } else {
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    assert.deepEqual(files.get("/input.xlsx"), input);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const text = pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("");
    assert.equal(text, "1/1/19901/1/1990");
  });
}
