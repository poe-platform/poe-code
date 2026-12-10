import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive, runSofficeCli, createSofficeCommand } from "./index.js";

for (const route of ["buffered", "command"]) for (const cached of ["all", "members"]) for (const format of ["csv", "html", "pdf", "xlsx"]) {
  it(`settles array dependents with array caches=${cached} in ${format} (${route})`, async () => {
    const number = (value: number) => `office:value-type="float" office:value="${value}"`;
    const source = createStoredZipArchive({
      mimetype: new TextEncoder().encode("application/vnd.oasis.opendocument.spreadsheet"),
      "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Test">
        ${[4, 8, 4, 3].map((value, row) => `<table:table-row><table:table-cell ${number(value)}/><table:table-cell ${row === 0 ? `table:formula="of:=[.A1:.A4]" table:number-matrix-columns-spanned="1" table:number-matrix-rows-spanned="4" ${cached === "all" ? number(value) : ""}` : number(value)}/></table:table-row>`).join("")}
        <table:table-row><table:table-cell table:formula="of:=[.B1]"/><table:table-cell ${number(4)}/><table:table-cell table:formula="of:=[.A5]=[.B5]"/></table:table-row>
        </table:table></office:spreadsheet></office:body></office:document-content>`)
    });
    const files = new Map([["/input.ods", source]]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", source);
    const args = ["--convert-to", format, "/input.ods"];
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "command failed");
    assert.deepEqual(route === "buffered" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), source);
    const output = route === "buffered" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
    if (format === "csv") assert.equal(new TextDecoder().decode(output), "4,4,\n8,8,\n4,4,\n3,3,\n4,4,TRUE\n");
    else if (format === "xlsx") {
      const sheet = XLSX.read(output, { type: "array" }).Sheets.Test!;
      assert.deepEqual([sheet.B1!.v, sheet.B2!.v, sheet.B3!.v, sheet.B4!.v, sheet.A5!.v, sheet.C5!.v], [4, 8, 4, 3, 4, true]);
      assert.equal(sheet.B1!.f, "A1:A4");
      assert.equal(sheet.A5!.f, "B1");
      assert.equal(sheet.C5!.f, "A5=B5");
    } else {
      const text = format === "pdf" ? PdfDocument.load(output).extractText() : new TextDecoder().decode(output);
      assert.ok(text.includes("TRUE"), text);
      assert.ok(!text.includes("FALSE"), text);
    }
  });
}
