import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core (MPL-2.0), sc/qa/unit/data/xlsx/textbox-CharKerningSpace.xlsx at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573; SHA256
// 4eac62e9b3284887d08d197405bf39ae4214a65828bdd08a5ace9cd1cda96fbd.
const original = new Uint8Array(readFileSync(new URL("./fixtures/textbox-CharKerningSpace.xlsx", import.meta.url)));
const encode = (text: string) => new TextEncoder().encode(text);
function fixture(control: boolean, drawing = true): Uint8Array {
  if (!control && drawing) return original;
  const parts = readZipArchiveEntries(original), path = "xl/worksheets/sheet1.xml";
  let sheet = new TextDecoder().decode(parts.get(path));
  if (control) sheet = sheet.replace("<sheetData/>", '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>CELL CONTROL</t></is></c></row></sheetData>');
  if (!drawing) sheet = sheet.replace('<drawing r:id="rId1"/>', "");
  parts.set(path, encode(sheet));
  return createStoredZipArchive(Object.fromEntries(parts));
}

for (const route of ["bytes", "file"]) for (const control of [false, true]) {
  for (const format of ["pdf", "xlsx"]) for (const existing of [false, true]) {
    it(`rejects unsupported XLSX text boxes without publishing ${format} (${route}, control=${control}, existing=${existing})`, async () => {
      const input = fixture(control), outputPath = `/out/input.${format}`, previous = encode("keep existing output");
      const files = new Map([["/input.xlsx", input]]), filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/input.xlsx", input);
      await mkdirFusePath(filesystem, "/out", { recursive: true });
      if (existing) {
        files.set(outputPath, previous);
        await writeFuseFile(filesystem, outputPath, previous);
      }
      let stderr = "";
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
      const result = route === "bytes" ? await runSofficeCli(args, files)
        : await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      assert.equal(result.exitCode, 1, "must reject instead of silently losing the AVAIL text box and outline");
      const diagnostic = "stderr" in result ? result.stderr : stderr;
      assert.ok(diagnostic.includes(format === "pdf" ? "Unsupported XLSX worksheet shape" : "Unsupported XLSX worksheet drawing"), diagnostic);
      assert.ok(diagnostic.includes("Sheet1"), diagnostic);
      if (route === "bytes") {
        assert.deepEqual(files.get(outputPath), existing ? previous : undefined);
        assert.deepEqual(files.get("/input.xlsx"), input);
      } else {
        assert.deepEqual((await readFuseDirectory(filesystem, "/out")).map(entry => new TextDecoder().decode(entry.name)), existing ? [`input.${format}`] : []);
        if (existing) assert.deepEqual(await readFuseFile(filesystem, outputPath), previous);
        assert.deepEqual(await readFuseFile(filesystem, "/input.xlsx"), input);
      }
    });
  }
}

for (const route of ["bytes", "file"]) it(`prints the cell control and skips unused tabs after removing the drawing (${route})`, async () => {
  const input = fixture(true, false), files = new Map([["/input.xlsx", input]]), filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.xlsx", input);
  let stderr = "";
  const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
  const result = route === "bytes" ? await runSofficeCli(args, files)
    : await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const pdf = PdfDocument.load(route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(filesystem, "/input.pdf"));
  assert.equal(pdf.pageCount, 1, "two genuinely blank tabs must remain skipped");
  assert.equal(pdf.extractText().trim(), "CELL CONTROL");
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "CELL CONTROL", "cell glyphs must actually be painted");
});

it("prints the control cell and skips unused tabs when the shape is removed", async () => {
  const parts = readZipArchiveEntries(fixture(true));
  parts.set("xl/drawings/drawing1.xml", new TextEncoder().encode('<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"/>'));
  const files = new Map([["/input.xlsx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/out/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  assert.ok(pdf.extractText().includes("CELL CONTROL"));
  assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("").includes("CELL CONTROL"));
});
