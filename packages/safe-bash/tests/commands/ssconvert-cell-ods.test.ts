import assert from "node:assert/strict";
import test from "node:test";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ssconvertCommands } from "../../src/commands/ssconvert/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published ssconvert exports portable Excel CELL through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.csv", new TextEncoder().encode("7\n"));
  const shell = new Shell({ fs }).use(ssconvertCommands());
  try {
    for (const script of [
      'ssconvert --set \'B1==EXCEL.CELL("contents",A2)\' /input.csv /input.xlsx',
      "ssconvert --recalc /input.xlsx /output.ods"
    ]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const entries = readZipArchiveEntries(await readFuseFile(fs, "/output.ods"));
    const xml = new TextDecoder().decode(entries.get("content.xml")!);
    assert.ok(!xml.includes("ORG.GNUMERIC.EXCEL.CELL"));
    assert.ok(xml.includes('IF(ISBLANK([.A2]);0;CELL(&quot;contents&quot;;[.A2]))'), xml.split('table:formula=')[1]?.slice(0, 200));
  } finally { await shell.dispose(); }
});
