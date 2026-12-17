import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { treeCommands } from "../../src/commands/tree/index.js";

test("published tree sorting survives shell execution and substitutions", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(treeCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/a.txt", new Uint8Array(1));
  await writeFuseFile(fs, "/work/B.txt", new Uint8Array(2));
  await mkdirFusePath(fs, "/work/zdir");
  for (const [source, output] of [
    ["tree -i --noreport -U --dirsfirst /work", "/work\na.txt\nB.txt\nzdir\n"],
    ['printf "%s\\n" "$(tree -i --noreport --filesfirst -r /work)"', "/work\na.txt\nB.txt\nzdir\n"],
    ["LC_ALL=en_US.UTF-8 tree -i --noreport /work", "/work\na.txt\nB.txt\nzdir\n"],
    ["tree -i --noreport --sort=size /work", "/work\nB.txt\na.txt\nzdir\n"],
  ] as const) {
    const result = await shell.exec(source);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, output, ""], source);
  }
});
