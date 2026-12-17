import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { revCommands } from "../../src/commands/rev/index.js";

test("published rev information options work through the shell and redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/--help", new TextEncoder().encode("abc\n"));
  const shell = new Shell({ fs }).use(revCommands());
  try {
    const help = await shell.exec("rev missing -h > help.txt");
    assert.deepEqual({ exitCode: help.exitCode, stdout: help.stdout, stderr: help.stderr }, {
      exitCode: 0, stdout: "", stderr: "",
    });
    assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/help.txt")).startsWith("Usage: rev "));
    const version = await shell.exec("rev missing --version");
    assert.deepEqual({ exitCode: version.exitCode, stdout: version.stdout, stderr: version.stderr }, {
      exitCode: 0, stdout: "rev (safe-bash virtual implementation)\n", stderr: "",
    });
    const file = await shell.exec("rev -- --help");
    assert.deepEqual({ exitCode: file.exitCode, stdout: file.stdout, stderr: file.stderr }, {
      exitCode: 0, stdout: "cba\n", stderr: "",
    });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/--help")), "abc\n");
  } finally { await shell.dispose(); }
});
