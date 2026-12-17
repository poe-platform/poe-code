import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

// Recorded LibreOffice 24.8.8 (@matbee/libreoffice-converter 2.7.2): ODS
// recalculates these expressions even when their stored result is 99.
for (const cached of [true, false]) for (const format of ["csv", "xlsx"]) {
  it(`refreshes nested ODS functions and Calc dates (${format}, cached=${cached})`, async () => {
    const formulas = ["1+1", "IF([.A1]&gt;0;SUM([.A1];3);0)", "DAY([.A1])", "SUM([.A1];3)", "WEEKNUM([.A1];21)", "[.C1]+[.D1]", "WEEKNUM(1;2)"];
    const encode = (text: string) => new TextEncoder().encode(text);
    const source = createStoredZipArchive({
      mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
      "META-INF/manifest.xml": encode('<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>'),
      "content.xml": encode(`<office:document-content office:version="1.2" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"><office:body><office:spreadsheet><table:table table:name="Data"><table:table-row>
        <table:table-cell office:value-type="float" office:value="2"/>
        ${formulas.map(formula => `<table:table-cell table:formula="of:=${formula}" ${cached ? 'office:value-type="float" office:value="99"' : ""}/>`).join("")}
        </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`)
    });
    for (const route of ["sdk", "command"]) {
      const fs = createMemoryFuseFileSystem(), files = new Map([["/input.ods", source]]), before = source.slice();
      await writeFuseFile(fs, "/input.ods", source);
      const args = ["--convert-to", format, "/input.ods"];
      let stderr = "";
      const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      assert.deepEqual(route === "sdk" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), before);
      const output = route === "sdk" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
      const book = XLSX.read(output.slice()), sheet = book.Sheets[book.SheetNames[0]!]!;
      assert.deepEqual(["A1", "B1", "C1", "D1", "E1", "F1", "G1", "H1"].map(address => sheet[address]?.v), [2, 2, 5, 1, 5, 1, 6, 53]);
      if (format === "xlsx") assert.equal(sheet.C1?.f, "IF(A1>0,SUM(A1,3),0)");
    }
  });
}
