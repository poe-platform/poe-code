import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { zcmpCommands } from "../src/commands/zcmp/index.js";

test("bundled zcmp preserves decoded verbose width and raw size narrowing", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zcmpCommands());
  try {
    await writeFuseFile(fs, "/a.gz", gzipSync("ab\ncd"));
    await writeFuseFile(fs, "/b.gz", gzipSync("aB\ncD"));
    await writeFuseFile(fs, "/b", Buffer.from("aB\ncD"));
    for (const [command, stdout] of [
      ["zcmp -l a.gz b.gz", "                  2 142 102\n                  5 144 104\n"],
      ["zcmp -lb -n100 a.gz b.gz", "  2 142 b    102 B\n  5 144 d    104 D\n"],
      ["zcmp -l a.gz b", "2 142 102\n5 144 104\n"],
    ]) {
      const result = await shell.exec(command!);
      assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, { stdout, stderr: "", exitCode: 1 });
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
