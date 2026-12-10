import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core sc/qa/unit/data/ods/conditionalformat_rangelist.ods
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
for (const populated of [false, true]) for (const route of ["bytes", "file"]) {
  it(`preserves dynamic ODS headers in XLSX and rendered PDF (${route}, populated=${populated})`, async () => {
    let input: Uint8Array = await readFile(new URL("./fixtures/conditionalformat_rangelist.ods", import.meta.url));
    if (populated) {
      const parts = readZipArchiveEntries(input);
      // Keep the original styles/master page and place 1 in F4 and F10.
      parts.set("content.xml", new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">
        <office:automatic-styles><style:style style:name="sheet" style:family="table" style:master-page-name="Default"/></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Renamed" table:style-name="sheet">
        <table:table-row table:number-rows-repeated="3"><table:table-cell/></table:table-row><table:table-row><table:table-cell table:number-columns-repeated="5"/><table:table-cell office:value-type="float" office:value="1"/></table:table-row>
        <table:table-row table:number-rows-repeated="5"><table:table-cell/></table:table-row><table:table-row><table:table-cell table:number-columns-repeated="5"/><table:table-cell office:value-type="float" office:value="1"/></table:table-row>
        </table:table></office:spreadsheet></office:body></office:document-content>`));
      input = createStoredZipArchive(Object.fromEntries(parts));
    }
    const files = new Map([["/input.ods", input]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.ods", input);
    const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.ods"];
    let stderr = "";
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "bytes" ? files.get("/out/input.xlsx")! : await readFuseFile(filesystem, "/out/input.xlsx");
    const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml")!));
    const headerFooter = xml.children.find(node => node.localName === "headerFooter")!;
    assert.deepEqual(headerFooter.children.map(node => [node.localName, node.text]), [["oddHeader", "&C&A"], ["oddFooter", "&CPage &P"]]);
    assert.ok(!headerFooter.attributes.some(attr => ["differentOddEven", "differentFirst"].includes(attr.localName) && ["1", "true"].includes(attr.value)));
    files.set("/export.xlsx", output);
    const rendered = await runSofficeCli(["--convert-to", "pdf", "/export.xlsx"], files);
    assert.equal(rendered.exitCode, 0, rendered.stderr);
    const pdf = PdfDocument.load(files.get("/export.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const text = pdf.extractText();
    assert.ok(text.includes(populated ? "Renamed" : "Sheet1"), text);
    assert.ok(text.includes("Page 1"), text);
    assert.ok(!text.includes("???"), text);
  });
}
