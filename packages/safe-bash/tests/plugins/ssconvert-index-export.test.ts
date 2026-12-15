import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ssconvertCommands } from "../../src/lazy-optional.js";
import { xlsxFormat } from "../../src/commands/ssconvert/formats/xlsx.js";
import { odsFormat } from "../../src/commands/ssconvert/formats/ods.js";

test("published ssconvert exports INDEX arrays and references through the shell", async t => {
  const input = await readFile(new URL("../../../spreadsheet-format-ods/src/fixtures/index/minimal.xlsx", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const shell = new Shell({ fs }).use(ssconvertCommands({ formats: [xlsxFormat, odsFormat] }));
  t.after(() => shell.dispose());
  for (const command of ["ssconvert --recalc /input.xlsx /direct.xlsx", "ssconvert /direct.xlsx /output.ods"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const xml = new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/output.ods")).get("content.xml"));
  for (const formula of [
    "INDEX([.A1:.C2];2;3)", "INDEX([.A1:.C2];1;2)", "SUM(INDEX([.A1:.C2];0;2))",
    "SUM(INDEX([.A1:.C2];2;0))", "ISREF(INDEX([.A1:.C2];2;3))", "SUM([.A1:.C2])"
  ]) assert.ok(xml.includes(`table:formula="of:=${formula}"`), formula);
  assert.ok(!xml.includes("ORG.GNUMERIC.EXCEL.INDEX"));
  assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), new Uint8Array(input));
});
