import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core (MPL-2.0), sc/qa/unit/data/xlsx/hidden_sheets.xlsx at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573; SHA256
// 837080e7711525b62104cc8a675d26b5903365ea25c0bb016ce3caa17f13761d.
for (const route of ["buffered", "retained"]) for (const formatted of [true, false]) {
  it(`renders XLSX header/footer font controls (${route}, formatted=${formatted})`, async () => {
    let input: Uint8Array = new Uint8Array(await readFile(new URL("./fixtures/hidden_sheets.xlsx", import.meta.url)));
    if (!formatted) {
      const entries = readZipArchiveEntries(input);
      for (const [name, bytes] of entries) if (name.startsWith("xl/worksheets/") && name.endsWith(".xml")) {
        const xml = new TextDecoder().decode(bytes).replaceAll('&amp;&quot;Times New Roman,Regular&quot;&amp;12', "");
        entries.set(name, new TextEncoder().encode(xml));
      }
      input = createStoredZipArchive(Object.fromEntries(entries));
    }
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
    let output: Uint8Array;
    if (route === "retained") {
      const filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/input.xlsx", input);
      let stderr = "";
      const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
      assert.equal(result.exitCode, 0, stderr);
      output = await readFuseFile(filesystem, "/out/input.pdf");
      assert.deepEqual(await readFuseFile(filesystem, "/input.xlsx"), input);
    } else {
      const files = new Map([["/input.xlsx", input]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/out/input.pdf")!;
      assert.deepEqual(files.get("/input.xlsx"), input);
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    const glyphs = page.evaluateDisplayList().glyphs;
    const header = glyphs.filter(glyph => glyph.baselineY > 700);
    const footer = glyphs.filter(glyph => glyph.baselineY < 100);
    assert.equal(header.map(glyph => glyph.unicode).join(""), "Sheet2");
    assert.equal(footer.map(glyph => glyph.unicode).join(""), "Page 1");
    for (const glyph of [...header, ...footer]) {
      assert.equal(glyph.fontSize, formatted ? 12 : 10);
      assert.ok(glyph.fontName?.includes(formatted ? "LiberationSerif" : "LiberationSans"), glyph.fontName);
    }
  });
}

it("renders mixed header fonts and sizes while preserving literal ampersand text", async () => {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/hidden_sheets.xlsx", import.meta.url))));
  for (const [name, bytes] of entries) if (name.startsWith("xl/worksheets/") && name.endsWith(".xml")) {
    const xml = new TextDecoder().decode(bytes);
    const start = xml.indexOf("<oddHeader>"), end = xml.indexOf("</oddHeader>");
    if (start < 0) continue;
    const header = '&L&"Times New Roman,Bold Italic"&12Left&C&"Times New Roman,Regular"&12one&24two&&[PAGE]&&P&Q&R&P/&N';
    entries.set(name, new TextEncoder().encode(xml.slice(0, start) + "<oddHeader>" + header.replaceAll("&", "&amp;") + xml.slice(end)));
  }
  const files = new Map([["/input.xlsx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.baselineY > 700);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Leftonetwo&[PAGE]&P&Q1/1");
  assert.ok(glyphs.slice(0, 4).every(glyph => glyph.fontSize === 12 && glyph.fontName?.includes("LiberationSerif-BoldItalic")));
  assert.ok(glyphs.slice(4, 7).every(glyph => glyph.fontSize === 12 && glyph.fontName?.includes("LiberationSerif")));
  const center = glyphs.slice(4, -3);
  assert.ok(center.slice(3).every(glyph => glyph.fontSize === 24));
  assert.equal(new Set(center.map(glyph => glyph.baselineY)).size, 1);
  assert.ok(Math.abs((center[0]!.bbox[0] + center.at(-1)!.bbox[2]) / 2 - 306) < 2);
  assert.ok(glyphs.slice(-3).every(glyph => glyph.fontSize === 10 && glyph.fontName?.includes("LiberationSans")));
});
