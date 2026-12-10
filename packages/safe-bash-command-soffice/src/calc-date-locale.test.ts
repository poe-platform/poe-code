import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

const decoder = new TextDecoder(), encoder = new TextEncoder();
const shown = "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false,false,1";

for (const frenchNumeric of [false, true]) for (const english of [false, true]) for (const route of ["buffered", "command"]) {
  it(`preserves ODS date locales across exports (${english ? "English" : "Hungarian"}, French numeric: ${frenchNumeric}, ${route})`, async () => {
    const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
      xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"
      xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2">
      <office:automatic-styles>
        <number:date-style style:name="localized" number:language="${english ? "en" : "hu"}" number:country="${english ? "US" : "HU"}">
          <number:year number:style="long"/><number:text>. </number:text><number:month number:style="long" number:textual="true"/>
          <number:text> </number:text><number:day/><number:text>.</number:text></number:date-style>
        <number:date-style style:name="numeric" ${frenchNumeric ? 'number:language="fr" number:country="FR"' : ""}><number:year number:style="long"/><number:text>.</number:text>
          <number:month number:style="long"/><number:text>.</number:text><number:day number:style="long"/></number:date-style>
        <style:style style:name="local" style:family="table-cell" style:data-style-name="localized"/>
        <style:style style:name="control" style:family="table-cell" style:data-style-name="numeric"/>
      </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1">
        <table:table-row/>
        <table:table-row><table:table-cell table:number-columns-repeated="4"/>
          <table:table-cell table:style-name="control" office:value-type="date" office:date-value="2024-03-05"/>
          <table:table-cell table:style-name="local" office:value-type="date" office:date-value="2024-03-05"/></table:table-row>
        <table:table-row table:number-rows-repeated="3"/>
        <table:table-row><table:table-cell table:number-columns-repeated="7"/>
          <table:table-cell table:number-columns-spanned="2" office:value-type="float" office:value="1234.567"/><table:covered-table-cell/>
          <table:table-cell table:formula="of:=SUM([.H6];1)" office:value-type="float" office:value="1235.567"/></table:table-row>
      </table:table></office:spreadsheet></office:body></office:document-content>`;
    const input = createStoredZipArchive({ "content.xml": encoder.encode(xml),
      mimetype: encoder.encode("application/vnd.oasis.opendocument.spreadsheet") });
    const month = english ? "March" : "március", lcid = english ? "409" : "40E";
    for (const format of frenchNumeric ? [shown, "html", "pdf", "xlsx"] : ["csv", shown, "html", "pdf", "xlsx"]) {
      const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input);
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.ods"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const extension = format.split(":")[0]!;
      const destination = `/out/input${format === shown ? "-Sheet1" : ""}.${extension}`;
      const output = route === "buffered" ? files.get(destination)! : await readFuseFile(fs, destination);
      if (extension === "csv") {
        const rows = decoder.decode(output).split("\n").map(row => row.replaceAll("\r", "").split(","));
        assert.equal(rows[1]![5]!.replaceAll('"', ""), format === shown ? `2024. ${month} 5.` : english ? "03/05/2024" : "2024.03.05.");
        assert.equal(rows[1]![4], format === shown ? "2024.03.05" : "03/05/2024");
        assert.equal(rows[5]![7], "1234.567");
        assert.equal(rows[5]![9], "1235.567");
      } else if (extension === "html") {
        assert.ok(decoder.decode(output).includes(`2024. ${month} 5.`));
        assert.ok(decoder.decode(output).includes("2024.03.05"));
      } else if (extension === "pdf") {
        const text = PdfDocument.load(output).extractText();
        assert.ok(text.includes("2024.03.05"));
      } else {
        const zip = readZipArchiveEntries(output);
        assert.ok(decoder.decode(zip.get("xl/styles.xml")).includes(`[$-${lcid}]`));
        if (frenchNumeric) assert.ok(decoder.decode(zip.get("xl/styles.xml")).includes("[$-40C]"));
        const sheet = decoder.decode(zip.get("xl/worksheets/sheet1.xml"));
        assert.ok(sheet.includes("<v>45356</v>"));
        assert.ok(sheet.includes('ref="H6:I6"'));
        assert.ok(sheet.includes("SUM(H6,1)"));
        assert.ok(sheet.includes("<v>1235.567</v>"));
        const reopened = new Map([["/reopened.xlsx", output]]);
        const converted = await runSofficeCli(["--convert-to", shown, "/reopened.xlsx"], reopened);
        assert.equal(converted.exitCode, 0, converted.stderr);
        assert.ok(decoder.decode(reopened.get("/reopened-Sheet1.csv")).includes(`2024. ${month} 5.`));
        assert.ok(decoder.decode(reopened.get("/reopened-Sheet1.csv")).includes("2024.03.05"));
      }
      assert.deepEqual(route === "buffered" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), input);
      const sentinel = encoder.encode("existing destination");
      const syncFiles = new Map([["/input.ods", input], [destination, sentinel]]);
      const sync = runSofficeCliSync(args, syncFiles);
      assert.equal(sync.exitCode, 1);
      assert.ok(sync.stderr.includes("asynchronous runSofficeCli API"));
      assert.deepEqual(syncFiles, new Map([["/input.ods", input], [destination, sentinel]]));
    }
  });
}
