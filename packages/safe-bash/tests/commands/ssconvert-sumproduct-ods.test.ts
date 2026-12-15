import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ssconvertCommands } from "../../src/commands/ssconvert/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published ssconvert exports portable SUMPRODUCT through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL("../../../spreadsheet-format-ods/src/fixtures/sumproduct/minimal.xlsx", import.meta.url)));
  await writeFuseFile(fs, "/input.xlsx", input);
  const shell = new Shell({ fs }).use(ssconvertCommands());
  try {
    for (const script of [
      "ssconvert --recalc /input.xlsx /bridge.ods",
      "ssconvert --recalc /bridge.ods /roundtrip.xlsx",
      "ssconvert --recalc /roundtrip.xlsx /repeated.ods"
    ]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    for (const path of ["/bridge.ods", "/repeated.ods"]) {
      const xml = new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, path)).get("content.xml")!);
      assert.ok(!xml.includes("ORG.GNUMERIC.SUMPRODUCT"));
      assert.ok(!xml.includes("ORG.GNUMERIC.EXCEL.IF"));
      assert.ok(xml.includes('of:=SUMPRODUCT(IF(ISLOGICAL([.A1:.B2]);0;[.A1:.B2]);IF(ISLOGICAL([.D1:.E2]);0;[.D1:.E2]))'));
      const result = await shell.exec(`ssconvert --recalc --export-range=J1:J5 ${path} /values.csv`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/values.csv")), "4\n6\n6\n69\n6\n");
    }
    assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
  } finally { await shell.dispose(); }
});
