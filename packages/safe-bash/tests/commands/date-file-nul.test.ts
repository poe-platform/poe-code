import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date parses NUL prefixes through file input and command substitution", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/dates", new TextEncoder().encode("@0\0ignored\n@1\n"));
  const shell = new Shell({ fs, commands: new CommandRegistry(createDateCommands()) });
  try {
    for (const script of [
      "date -f /dates +%s",
      "date -f - +%s </dates",
      'value=$(date -f /dates +%s); date -d @0 "+$value"',
    ]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "0\n1\n");
      assert.equal(result.stderr, "");
    }
  } finally { await shell.dispose(); }
});

test("bundled date counts bytes after NUL against the shell input budget", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands()) });
  const stdin = new TextEncoder().encode("@0\0ignored\n");
  try {
    await assert.rejects(shell.exec("date -f - +%s", { stdin, limits: { maxInputBytes: stdin.length - 1 } }),
      { name: "ShellLimitError", limit: "maxInputBytes" });
    const result = await shell.exec("date -f - +%s", { stdin, limits: { maxInputBytes: stdin.length } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "0\n");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});
