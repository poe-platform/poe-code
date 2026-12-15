import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ssconvertCommands } from "../../src/commands/ssconvert/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const [fixture, range, expected] of [
  ["numeric", "J1:J6", "3\n4\n3\n4\n12\n3\n"],
  ["profile", "A1:A5", "0\n#NUM!\n4\n3\n12\n"]
]) test(`published ssconvert preserves portable ${fixture} COUNT and AVERAGE through the shell`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL(`../../../spreadsheet-format-ods/src/fixtures/aggregation/${fixture}.xlsx`, import.meta.url)));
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
      assert.ok(!xml.includes("ORG.GNUMERIC.EXCEL.COUNT"));
      assert.ok(!xml.includes("ORG.GNUMERIC.EXCEL.AVERAGE"));
      const result = await shell.exec(`ssconvert --recalc --export-range=${range} ${path} /values.csv`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/values.csv")), expected);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
  } finally { await shell.dispose(); }
});
