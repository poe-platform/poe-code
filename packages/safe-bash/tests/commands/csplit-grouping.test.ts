import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { csplitCommands } from "../../src/commands/csplit/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const [locale, suffix] of [["en_US.UTF-8", "1,000"], ["fr_FR.UTF-8", "1\u202f000"], ["C", "1000"]]) {
  test(`bundled csplit numeric grouping in ${locale}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new TextEncoder().encode("x\n".repeat(1001)));
    const shell = new Shell({ fs, cwd: "/", env: { LC_NUMERIC: locale! } }).use(csplitCommands());
    try {
      const result = await shell.exec('csplit -b "%\'u" /input 1 "{999}"');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "0\n" + "2\n".repeat(999) + "4\n");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/xx" + suffix)), "x\nx\n");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/xx999")), "x\n");
      if (locale !== "C") await assert.rejects(readFuseFile(fs, "/xx1000"), { code: "ENOENT" });
    } finally { await shell.dispose(); }
  });
}
