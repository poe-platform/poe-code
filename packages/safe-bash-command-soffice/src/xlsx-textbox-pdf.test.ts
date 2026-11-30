import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core, MPL-2.0, sc/qa/unit/data/xlsx/textbox-CharKerningSpace.xlsx
// Revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573; SHA256
// 4eac62e9b3284887d08d197405bf39ae4214a65828bdd08a5ace9cd1cda96fbd.
const original = readFileSync(new URL("../fixtures/textbox-CharKerningSpace.xlsx", import.meta.url));
const entries = readZipArchiveEntries(original);
const sheetPath = "xl/worksheets/sheet1.xml";
const sheet = new TextDecoder().decode(entries.get(sheetPath)!);
entries.set(sheetPath, new TextEncoder().encode(sheet.replace("<sheetData/>", '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>CELL CONTROL</t></is></c></row></sheetData>')));
const control = createStoredZipArchive(Object.fromEntries(entries));

for (const [name, input] of [["drawing-only", original], ["cell-control", control]] as const) {
  for (const format of ["pdf", "xlsx"]) for (const route of ["async", "file"]) {
    it(`rejects ${name} DrawingML text box before publishing ${format} (${route})`, async () => {
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
      const message = format === "pdf" ? "Unsupported XLSX worksheet shape" : "Unsupported XLSX worksheet drawing";
      if (route === "async") {
        const files = new Map([["/input.xlsx", input]]);
        const result = await runSofficeCli(args, files);
        assert.notEqual(result.exitCode, 0);
        assert.ok(result.stderr.includes(message), result.stderr);
        assert.equal(files.has(`/out/input.${format}`), false);
        assert.deepEqual(files.get("/input.xlsx"), input);
      } else {
        const filesystem = new MemoryFileSystem();
        await filesystem.writeFile("/input.xlsx", input);
        let stderr = "";
        const result = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        assert.notEqual(result.exitCode, 0);
        assert.ok(stderr.includes(message), stderr);
        await assert.rejects(filesystem.readFile(`/out/input.${format}`));
        assert.deepEqual(await filesystem.readFile("/input.xlsx"), new Uint8Array(input));
      }
    });
  }
}

it("prints the control cell and skips unused tabs when the shape is removed", async () => {
  const parts = readZipArchiveEntries(control);
  parts.set("xl/drawings/drawing1.xml", new TextEncoder().encode('<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"/>'));
  const files = new Map([["/input.xlsx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/out/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  assert.ok(pdf.extractText().includes("CELL CONTROL"));
  assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("").includes("CELL CONTROL"));
});
