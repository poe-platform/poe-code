import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core (MPL-2.0), sc/qa/unit/data/xls/opencl/financial/db.xls
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
for (const size of [12, 18]) it(`preserves XLS header/footer fonts through PDF and XLSX (${size}pt)`, async t => {
  t.mock.method(Date, "now", () => Date.UTC(2000, 0, 1));
  const input = new Uint8Array(await readFile(new URL("./fixtures/db.xls", import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), "e9cd030540daeed23adcfc3cbd651082cb1fc243f947e00f8df76ff94ee860bf");
  if (size === 18) {
    let changed = 0;
    for (let i = 0; i < input.length - 2; i++) if (input[i] === 38 && input[i + 1] === 49 && input[i + 2] === 50) {
      input[i + 2] = 56; changed++;
    }
    assert.equal(changed, 2);
  }
  const original = input.slice(), files = new Map([["/input.xls", input]]);
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.xls", input);
  for (const format of ["pdf", "xlsx", "csv"]) {
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xls"];
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    let stderr = "";
    const retained = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(retained.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(await readFuseFile(filesystem, `/out/input.${format}`), files.get(`/out/input.${format}`));
  }
  assert.deepEqual(input, original);
  assert.deepEqual(await readFuseFile(filesystem, "/input.xls"), original);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(files.get("/out/input.xlsx")!).get("xl/worksheets/sheet1.xml")!));
  const headers = xml.children.find(node => node.localName === "headerFooter")!;
  assert.deepEqual(headers.children.map(node => [node.localName, node.text]), [
    ["oddHeader", `&C&"Times New Roman,Regular"&${size}&A`],
    ["oddFooter", `&C&"Times New Roman,Regular"&${size}Page &P`]
  ]);
  const cells = xml.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  assert.equal(cells.length, 57);
  assert.equal(cells.filter(cell => cell.children.some(node => node.localName === "f")).length, 10);
  for (const ref of ["B3", "B8", "B10"]) assert.ok(!cells.some(cell => cell.attributes.some(a => a.localName === "r" && a.value === ref)));
  files.set("/roundtrip.xlsx", files.get("/out/input.xlsx")!);
  for (const format of ["pdf", "csv"]) {
    const result = await runSofficeCli(["--convert-to", format, "/roundtrip.xlsx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  assert.deepEqual(files.get("/roundtrip.csv"), files.get("/out/input.csv"));
  for (const path of ["/out/input.pdf", "/roundtrip.pdf"]) {
    const pdf = PdfDocument.load(files.get(path)!);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const header = glyphs.filter(glyph => glyph.baselineY > 710), footer = glyphs.filter(glyph => glyph.baselineY < 100);
    assert.equal(header.map(glyph => glyph.unicode).join(""), "Sheet1");
    assert.equal(footer.map(glyph => glyph.unicode).join(""), "Page 1");
    for (const glyph of [...header, ...footer]) {
      assert.equal(glyph.fontSize, size);
      assert.ok(glyph.fontName?.includes("LiberationSerif"), glyph.fontName);
    }
  }
});
