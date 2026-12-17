import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { readlinkCommands } from "../../src/commands/readlink/index.js";
import { symlinkFusePath } from "@poe-code/safe-fs/runtime-core";

test("bundled readlink reports original operands and exposes complete diagnostic help", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(readlinkCommands());
  try {
    await symlinkFusePath(fs, "target", "/link");
    const failed = await shell.exec("LC_ALL=C readlink -v './missing name' /link");
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.stdout, "target\n", failed.stderr);
    assert.equal(failed.stderr, "readlink: './missing name': No such file or directory\n");
    const utf8 = await shell.exec("LC_ALL=en_US.UTF-8 readlink -v é");
    assert.equal(utf8.exitCode, 1);
    assert.equal(utf8.stdout, "");
    assert.equal(utf8.stderr, "readlink: é: No such file or directory\n");
    const usage = await shell.exec("readlink");
    assert.equal(usage.exitCode, 1);
    assert.equal(usage.stdout, "");
    assert.equal(usage.stderr, "readlink: missing operand\nTry 'readlink --help' for more information.\n");
    const help = await shell.exec("readlink --help");
    assert.equal(help.exitCode, 0);
    assert.equal(help.stderr, "");
    for (const option of ["-q, --quiet", "-s, --silent", "-v, --verbose"]) assert.ok(help.stdout.includes(option));
  } finally { await shell.dispose(); }
});
