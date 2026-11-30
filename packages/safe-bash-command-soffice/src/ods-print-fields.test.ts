import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

for (const populated of [false, true]) for (const route of ["bytes", "file"]) {
  it(`keeps dynamic ODS print fields through XLSX (${route}, populated=${populated})`, async () => {
    const source = await readFile(new URL("../../safe-bash-command-ssconvert/src/fixtures/ods/conditionalformat_rangelist.ods", import.meta.url));
    const entries = readZipArchiveEntries(source);
    if (populated) entries.set("content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("content.xml")!)
      .replaceAll('table:style-name="ce1"/>', 'table:style-name="ce1" office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell>')));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const files = new Map([["/input.ods", input]]), filesystem = new MemoryFileSystem();
    await filesystem.writeFile("/input.ods", input);
    const args = ["--headless", "--convert-to", "xlsx", "/input.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    if (route === "file") files.set("/input.xlsx", await filesystem.readFile("/input.xlsx"));
    const xml = new TextDecoder().decode(readZipArchiveEntries(files.get("/input.xlsx")!).get("xl/worksheets/sheet1.xml")!);
    assert.ok(xml.includes("<oddHeader>&amp;C&amp;A</oddHeader>"), xml);
    assert.ok(xml.includes("<oddFooter>&amp;CPage &amp;P</oddFooter>"), xml);
    assert.ok(!xml.includes("<evenHeader>"));
    assert.ok(!xml.includes("<evenFooter>"));
    const rendered = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
    assert.equal(rendered.exitCode, 0, rendered.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const headerY = Math.max(...glyphs.map(glyph => glyph.baselineY));
    assert.equal(glyphs.filter(glyph => glyph.baselineY === headerY).map(glyph => glyph.unicode).join(""), "Sheet1");
    assert.equal(glyphs.filter(glyph => glyph.baselineY < 100).map(glyph => glyph.unicode).join(""), "Page 1");
  });
}
