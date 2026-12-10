import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

for (const route of ["sdk", "command"]) for (const width of [7.125, 8.5, 4]) {
  test(`Calc fits bold decimal numbers at column width ${width} (${route})`, async () => {
    const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const input = createStoredZipArchive(Object.fromEntries(Object.entries({
      ...xlsxMetadata("Numbers"),
      "xl/styles.xml": `<styleSheet xmlns="${ns}"><numFmts><numFmt numFmtId="164" formatCode="0.000"/></numFmts><fonts><font><sz val="10"/><name val="Liberation Sans"/></font><font><b/><sz val="10"/><name val="Liberation Sans"/></font></fonts><cellStyleXfs><xf numFmtId="0" fontId="0"/></cellStyleXfs><cellXfs><xf numFmtId="0" fontId="0"/><xf numFmtId="164" fontId="1" applyFont="1" applyNumberFormat="1"><alignment horizontal="right"/></xf></cellXfs><cellStyles><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"/></sheetViews><cols><col min="1" max="1" width="${width}" customWidth="1"/></cols><sheetData>${[99, 100, 101, 719].map((value, index) => `<row r="${index + 1}"><c r="A${index + 1}" s="1"><v>${value}</v></c></row>`).join("")}</sheetData></worksheet>`
    }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
    const files = new Map([["/input.xlsx", input]]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
    let stderr = "";
    const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "sdk" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), input);
    const pdf = PdfDocument.load(route === "sdk" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    if (width === 4) {
      assert.ok(text.includes("#"), text);
      assert.ok(!text.includes("100.000"), text);
    } else {
      assert.equal(text, "99.000100.000101.000719.000");
      assert.ok(glyphs.every(glyph => glyph.fontSize === 10));
      // Liberation Sans Bold's digit advance at 10pt is 5.5615pt, not 6pt.
      assert.ok(Math.abs(glyphs[1]!.bbox[0] - glyphs[0]!.bbox[0] - 5.5615234375) < 0.01);
    }
  });
}

// Apache POI 47813.xlsx, Apache-2.0, commit
// 52401ba0d834014c098a60873f24022ee401df3f; reduced to four numbers,
// Liberation Sans, Letter portrait, with the other original tabs hidden.
for (const route of ["sdk", "command"]) test(`prints the reduced real workbook with its hidden chart tab (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/numbers-small.xlsx", import.meta.url)));
  const files = new Map([["/input.xlsx", input]]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
  let stderr = "";
  const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(route === "sdk" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), input);
  const pdf = PdfDocument.load(route === "sdk" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Angle99.000100.000101.000719.000");
  assert.ok(glyphs.every(glyph => glyph.fontSize === 10));
});
