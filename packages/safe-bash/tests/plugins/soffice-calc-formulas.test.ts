import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { createStoredZipArchive, sofficeCommands } from "../../src/commands/soffice/index.js";

test("bundled soffice refreshes ODS function caches with Calc date conventions", async () => {
  const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"><office:body><office:spreadsheet><table:table table:name="Data"><table:table-row>
    <table:table-cell office:value-type="float" office:value="2"/>
    ${["IF([.A1]&gt;0;SUM([.A1];3);0)", "DAY([.A1])", "WEEKNUM(1;2)"].map(formula =>
      `<table:table-cell table:formula="of:=${formula}" office:value-type="float" office:value="99"/>`).join("")}
    </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`) });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.ods", input);
  const result = await new Shell({ fs }).use(sofficeCommands()).exec("soffice --convert-to csv /input.ods");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.csv")), "2,5,1,53\n");
  assert.deepEqual(await readFuseFile(fs, "/input.ods"), input);
});
