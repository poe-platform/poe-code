import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("bundled ls applies accepted classify abbreviations in option order", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d/sub", { recursive: true });
  await writeFuseFile(fs, "/d/a", new Uint8Array());
  await setattrFusePath(fs, "/d/a", { mode: 0o755 });
  await symlinkFusePath(fs, "a", "/d/link");
  await symlinkFusePath(fs, "d", "/dir-link");
  const shell = new Shell({ fs }).use(lsCommands());
  t.after(() => shell.dispose());
  for (const [command, stdout] of [
    ["ls --classi /d", "a*\nlink@\nsub/\n"],
    ["ls --classi /dir-link", "/dir-link@\n"],
    ["ls --classi -p /d", "a\nlink\nsub/\n"],
    ["ls --classi --indicator-style=none /d", "a\nlink\nsub\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout, command);
  }
});
