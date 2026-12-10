import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli, createSofficeCommand } from "./index.js";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { xlsxMetadata } from "./xlsx-parts.js";

for (const start of [5, 8]) for (const cached of [false, true]) for (const route of ["buffered", "command"]) {
  it(`recalculates ROW/INDIRECT arrays with start=${start}, cached=${cached} (${route})`, async () => {
    const cache = (value: number) => cached ? `<v>${value}</v>` : "";
    const source = createStoredZipArchive(Object.fromEntries(Object.entries({
      ...xlsxMetadata("Tests"),
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
        <row r="4"><c r="B4"><f t="array" ref="B4:B7">ROW($A1:$IV4)</f>${cache(1)}</c></row>
        <row r="5"><c r="B5">${cache(2)}</c></row>
        <row r="6"><c r="B6">${cache(3)}</c></row>
        <row r="7"><c r="B7">${cache(4)}</c></row>
        <row r="9"><c r="B9"><f t="array" ref="B9:B11">ROW(INDIRECT(E9&amp;":"&amp;E10))</f>${cache(5)}</c><c r="E9"><v>${start}</v></c></row>
        <row r="10"><c r="B10">${cache(6)}</c><c r="E10"><v>${start + 2}</v></c></row>
        <row r="11"><c r="B11">${cache(7)}</c></row>
        <row r="13"><c r="B13"><f t="array" ref="B13:B15">ROW(INDIRECT(E9&amp;":"&amp;E9))</f>${cache(5)}</c></row>
        <row r="14"><c r="B14">${cache(5)}</c></row>
        <row r="15"><c r="B15">${cache(5)}</c></row>
      </sheetData></worksheet>`
    }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
    const args = ["--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
    let output: Uint8Array;
    if (route === "command") {
      const filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/input.xlsx", source);
      let stderr = "";
      const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs:filesystem,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      output = await readFuseFile(filesystem, "/out/input.pdf");
      assert.deepEqual(await readFuseFile(filesystem, "/input.xlsx"), source);
    } else {
      const files = new Map([["/input.xlsx", source]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      output = files.get("/out/input.pdf")!;
      assert.deepEqual(files.get("/input.xlsx"), source);
    }
    assert.equal(PdfDocument.load(output).getPages().flatMap(page => page.evaluateDisplayList().glyphs).map(glyph => glyph.unicode).join(""),
      [1, 2, 3, 4, start, start, start + 1, start + 2, start + 2, start, start, start].join(""));
  });
}
