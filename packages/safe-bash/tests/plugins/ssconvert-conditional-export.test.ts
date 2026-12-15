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

test("published ssconvert exports portable scalar Excel conditionals through the shell", async t => {
  const input = await readFile(new URL("../../../spreadsheet-format-ods/src/fixtures/conditionals/scalar.xlsx", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const shell = new Shell({ fs }).use(ssconvertCommands({ formats: [xlsxFormat, odsFormat] }));
  t.after(() => shell.dispose());
  for (const command of ["ssconvert --recalc /input.xlsx /direct.xlsx", "ssconvert /direct.xlsx /output.ods"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const xml = new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/output.ods")).get("content.xml"));
  assert.ok(!xml.includes("ORG.GNUMERIC.EXCEL.IF"));
  assert.equal(xml.split('table:formula="of:=IF(').length, 10);
  assert.equal(xml.split('table:formula="of:=IFERROR(').length, 8);
  for (const formula of [
    "IF([.A1]&gt;0;11;1/0)", 'IF([.A1]=0;NA();&quot;東京&quot;)',
    'IF(TRUE();&quot;00123&quot;;NA())', "IF(FALSE();99)", "IF(TRUE();;99)",
    'IFERROR(1/0;&quot;fallback&quot;)', "IFERROR([.A1];1/0)", "IFERROR([.A6];19)",
    "SUM([.A1:.A3])"
  ]) assert.ok(xml.includes(`table:formula="of:=${formula}"`), formula);
  assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), new Uint8Array(input));
});
