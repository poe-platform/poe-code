import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { duCommands } from "../../src/commands/du/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled du preserves requested grand totals through threshold filtering", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(120));
  await writeFuseFile(fs, "/empty", new Uint8Array());
  await writeFuseFile(fs, "/two", new Uint8Array(2));
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C" } }).use(duCommands()).use(printfCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [args, stdout] of [
    ["-bc --threshold=2 /file", "1\ttotal\n"],
    ["-bc --threshold=1 /empty", "0\ttotal\n"],
    ["-bc --threshold=-1 /file /two", "1\t/file\n3\ttotal\n"],
    ["-bch --threshold=2 /file", "1\ttotal\n"],
    ["--inodes -c --threshold=2 /file", "1\ttotal\n"],
    ["-bc --threshold=2 --exclude='*' /file", "0\ttotal\n"],
    ["-b --threshold=2 /file", ""],
    ["-bc --threshold=0 /file", "1\t/file\n1\ttotal\n"],
  ]) {
    for (const script of [`du ${args}`, ...(stdout ? [`printf '%s\\n' "$(du ${args})"`] : [])]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, script);
      assert.equal(result.stderr, "", script);
      assert.equal(result.stdout, stdout, script);
    }
  }
});
