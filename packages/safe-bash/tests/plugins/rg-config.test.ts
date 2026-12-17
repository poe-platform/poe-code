import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rgCommands } from "../../src/commands/rg/index.js";

test("rg accepts its sole pattern from config through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/config", new TextEncoder().encode("--regexp=foo\n"));
  await writeFuseFile(fs, "/input", new TextEncoder().encode("foo\nbar\n"));
  const shell = new Shell({ fs }).use(rgCommands());
  try {
    for (const [command, stdout] of [["rg < /input", "foo\n"], ["rg --no-config bar < /input", "bar\n"]]) {
      const result = await shell.exec(command!, { env: { RIPGREP_CONFIG_PATH: "/config" } });
      assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
        exitCode: 0, stdout, stderr: "",
      });
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input")), "foo\nbar\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/config")), "--regexp=foo\n");
  } finally { await shell.dispose(); }
});
