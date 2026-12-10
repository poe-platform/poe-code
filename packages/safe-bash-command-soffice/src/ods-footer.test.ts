import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { runSofficeCli, runSofficeFileCli, readZipArchiveEntries, createStoredZipArchive } from "./index.js";

// LibreOffice core sc/qa/unit/data/ods/shared-formula/3d-reference.ods
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
it("prints the current date in a nested ODS footer field with byte/file parity", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 10, 30, 12, 34, 56) });
  // Exercise the original nested footer/styles without materializing the real
  // workbook's million blank rows in a unit test. The complete file is used for visual QA.
  const parts = readZipArchiveEntries(await readFile(new URL("./fixtures/3d-reference.ods", import.meta.url)));
  const input = createStoredZipArchive({
    mimetype: parts.get("mimetype")!, "styles.xml": parts.get("styles.xml")!, "settings.xml": parts.get("settings.xml")!,
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0">
      <office:automatic-styles><style:style style:name="sheet" style:family="table" style:master-page-name="PageStyle_5f_Coefficients"/></office:automatic-styles>
      <office:body><office:spreadsheet><table:table table:name="Coefficients" table:style-name="sheet"><table:table-row><table:table-cell office:value-type="float" office:value="1"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`)
  });
  let reference: Uint8Array | undefined;
  for (const route of ["bytes", "file"]) {
    const files = new Map<string, Uint8Array>([["/input.ods", input]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.ods", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.ods"];
    let stderr = "";
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(filesystem, "/input.pdf");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const lines = pdf.extractPages()[0]!.blocks.flatMap(block => block.lines);
    const date = lines.find(line => line.text.includes("11/30/2026"));
    assert.ok(date, "dynamic date uses the print date, not the 2014 cache or placeholder");
    assert.ok(date.bbox[0] < 100 && date.bbox[1] < 100, "date stays in the bottom-left footer");
    assert.ok(pdf.extractText().includes("Years"));
    assert.ok(pdf.extractText().includes("Page"));
    assert.deepEqual([pdf.extractPages()[0]!.width, pdf.extractPages()[0]!.height], [612, 792]);
    if (reference) assert.deepEqual(output, reference);
    reference = output;
  }
});

it("formats dynamic date/time fields and preserves fixed fields", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 10, 30, 12, 34, 56) });
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"';
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    mimetype: "application/vnd.oasis.opendocument.spreadsheet",
    "content.xml": `<office:document-content ${ns}><office:automatic-styles><style:style style:name="sheet" style:family="table" style:master-page-name="Default"/></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet" table:style-name="sheet"><table:table-row><table:table-cell office:value-type="float" office:value="1"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`,
    "styles.xml": `<office:document-styles ${ns}><office:styles>
      <number:date-style style:name="iso"><number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/></number:date-style>
      </office:styles><office:master-styles><style:master-page style:name="Default"><style:header><text:p><text:span><text:date style:data-style-name="iso">stale</text:date> <text:time>stale</text:time></text:span></text:p></style:header>
      <style:footer><text:p><text:span><text:date text:fixed="true" text:date-value="2014-02-21">02/21/2014</text:date> <text:time text:fixed="1" text:time-value="01:02:03">01:02:03</text:time></text:span></text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`
  }).map(([name, content]) => [name, new TextEncoder().encode(content)])));
  const files = new Map([["/input.ods", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const text = PdfDocument.load(files.get("/input.pdf")!).extractText();
  for (const expected of ["2026-11-30", "12:34:56", "02/21/2014", "01:02:03"]) assert.ok(text.includes(expected), text);
  assert.ok(!text.includes("stale"));
});
