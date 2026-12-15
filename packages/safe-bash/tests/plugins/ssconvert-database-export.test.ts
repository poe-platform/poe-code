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

test("published ssconvert exports portable Excel database aggregates through the shell", async t => {
  const input = await readFile(new URL("../../../spreadsheet-format-ods/src/fixtures/database/minimal.xlsx", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const shell = new Shell({ fs }).use(ssconvertCommands({ formats: [xlsxFormat, odsFormat] }));
  t.after(() => shell.dispose());
  for (const command of ["ssconvert --recalc /input.xlsx /direct.xlsx", "ssconvert /direct.xlsx /output.ods"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const xml = new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/output.ods")).get("content.xml"));
  const args = '[.A1:.B4];&quot;Amount&quot;;[.D1:.D2]';
  for (const name of ["DMIN", "DMAX", "DAVERAGE"]) {
    const empty = `DSUM(${args})` + (name === "DAVERAGE" ? "/0" : "");
    assert.ok(xml.includes(`table:formula="of:=IF(DCOUNT(${args});${name}(${args});${empty})"`), name);
  }
  for (const name of ["DSUM", "DCOUNT"])
    assert.ok(xml.includes(`table:formula="of:=${name}(${args})"`), name);
  assert.ok(!xml.includes("ORG.GNUMERIC.EXCEL."));
  assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), new Uint8Array(input));
});
