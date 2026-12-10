import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);

// Keep values and styles separate, as in LibreOffice-generated ODS documents.
function fixture(): Uint8Array {
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "styles.xml": encode(`<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"><office:styles>
      <number:percentage-style style:name="percent"><number:number number:decimal-places="1" number:min-integer-digits="1"/><number:text>%</number:text></number:percentage-style>
    </office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0">
      <office:automatic-styles>
        <number:date-style style:name="date"><number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/></number:date-style>
        <number:time-style style:name="time"><number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long"/><number:text> </number:text><number:am-pm/></number:time-style>
        <style:style style:name="d" style:family="table-cell" style:data-style-name="date"/>
        <style:style style:name="t" style:family="table-cell" style:data-style-name="time"/>
        <style:style style:name="p" style:family="table-cell" style:data-style-name="percent"/>
      </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Plan"><table:table-row>
        <table:table-cell office:value-type="string"><text:p>ship</text:p></table:table-cell>
        <table:table-cell table:style-name="d" office:value-type="date" office:date-value="2024-01-15"/>
        <table:table-cell table:style-name="t" office:value-type="time" office:time-value="PT13H30M00S"/>
        <table:table-cell table:style-name="p" office:value-type="percentage" office:value="0.256"/>
        <table:table-cell office:value-type="float" office:value="42.5"/>
      </table:table-row></table:table></office:spreadsheet></office:body>
    </office:document-content>`)
  });
}

for (const route of ["bytes", "file"]) for (const sheet of ["", "1", "-1"]) {
  it(`preserves ODS date, time and percentage display through ${route} CSV export with sheet ${sheet || "default"}`, async () => {
    const bytes = fixture(), files = new Map([["/plan.ods", bytes]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/plan.ods", bytes);
    const args = ["--convert-to", sheet ? `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,${sheet}` : "csv", "/plan.ods"];
    let stderr = "";
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = sheet ? "/plan-Plan.csv" : "/plan.csv";
    assert.equal(new TextDecoder().decode(route === "bytes" ? files.get(output) : await readFuseFile(fs, output)), 'ship,2024-01-15,"01:30:00 PM",25.6%,42.5\n');
  });
}
