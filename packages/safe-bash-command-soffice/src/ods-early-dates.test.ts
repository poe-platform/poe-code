import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const dates = ["1899-12-30", "1899-12-31", "1900-01-01", "1900-02-28", "1900-03-01", "1982-02-18T16:04:48",
  "1900-02-27T23:59:59.136", "1900-02-27T23:59:59.9136", "1900-02-28T23:59:59.9136",
  "1982-02-18T23:59:59.9136", "1982-02-18T12:00:00"];
const expected = ["12/30/1899 00:00:00", "12/31/1899 00:00:00", "01/01/1900 00:00:00",
  "02/28/1900 00:00:00", "03/01/1900 00:00:00", "02/18/1982 16:04:48",
  "02/27/1900 23:59:59", "02/27/1900 23:59:59", "02/28/1900 23:59:59",
  "02/18/1982 23:59:59", "02/18/1982 12:00:00"];
const encode = (text: string) => new TextEncoder().encode(text);
const source = createStoredZipArchive({
  mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
  "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0">
    <office:automatic-styles>
      <style:style style:name="wide" style:family="table-column"><style:table-column-properties style:column-width="3in"/></style:style>
      <number:date-style style:name="date"><number:month number:style="long"/><number:text>/</number:text><number:day number:style="long"/><number:text>/</number:text><number:year number:style="long"/><number:text> </number:text><number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long"/></number:date-style>
      <style:style style:name="d" style:family="table-cell" style:data-style-name="date"/>
    </office:automatic-styles><office:body><office:spreadsheet>${["First", "Data"].map(name => `<table:table table:name="${name}"><table:table-column table:style-name="wide"/>${dates.map(date => `<table:table-row><table:table-cell table:style-name="d" office:value-type="date" office:date-value="${date}"/></table:table-row>`).join("")}</table:table>`).join("")}</office:spreadsheet></office:body>
  </office:document-content>`)
});

for (const route of ["async", "file"]) for (const selector of [undefined, 2, -1]) for (const shown of [false, true]) {
  it(`preserves typed ODS dates (${route}, sheet=${selector}, shown=${shown})`, async () => {
    const files = new Map([["/dates.ods", source]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/dates.ods", source);
    const spec = selector === undefined && !shown ? "csv"
      : `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,${shown},false,false,${selector ?? 0}`;
    const args = ["--headless", "--convert-to", spec, "/dates.ods"];
    const result = route === "file" ? await runSofficeFileCli(args, {
      filesystem:fs, stdout: { async write() {} }, stderr: { async write() {} }
    }) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    const names = selector === -1 ? ["dates-First.csv", "dates-Data.csv"] : selector === 2 ? ["dates-Data.csv"] : ["dates.csv"];
    for (const name of names) {
      const bytes = route === "file" ? await readFuseFile(fs, `/${name}`) : files.get(`/${name}`);
      assert.equal(new TextDecoder().decode(bytes), expected.map(date => `"${date}"\n`).join(""));
    }
    assert.deepEqual(files.get("/dates.ods"), source);
  });
}

for (const route of ["async", "file"]) {
  it(`preserves typed ODS clocks in PDF (${route})`, async () => {
    const files = new Map([["/dates.ods", source]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/dates.ods", source);
    const args = ["--convert-to", "pdf", "/dates.ods"];
    const result = route === "file" ? await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} }
    }) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0);
    const bytes = route === "file" ? await readFuseFile(filesystem, "/dates.pdf") : files.get("/dates.pdf")!;
    const text = PdfDocument.load(bytes).extractText();
    assert.deepEqual(new Set(text.split("\n").filter(line => line.trim())), new Set(expected));
    assert.deepEqual(await readFuseFile(filesystem, "/dates.ods"), source);
  });
}
