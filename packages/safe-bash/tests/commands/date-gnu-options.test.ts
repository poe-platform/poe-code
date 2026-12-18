import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date preserves debug stderr through command substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands()) });
  try {
    for (const script of ["date --debug -u --da=@0 +%s", 'value=$(date --debug -u --da=@0 +%s); date -d @0 "+$value"']) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "0\n");
      assert.ok(result.stderr.includes('date: input: "@0"\n'), result.stderr);
      assert.ok(result.stderr.includes("date: final: 0.000000000 (epoch-seconds)\n"), result.stderr);
    }
  } finally { await shell.dispose(); }
});

test("bundled date uses configured resolution in ordinary and substituted output", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands({
    clock() { assert.fail("unexpected clock read"); }, clockResolutionNanoseconds: 1000,
  })) });
  try {
    for (const script of ["date --res", 'value=$(date --res); date -d @0 "+$value"']) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "0.000001000\n");
      assert.equal(result.stderr, "");
    }
    const ambiguous = await shell.exec("date --d");
    assert.equal(ambiguous.exitCode, 1);
    assert.equal(ambiguous.stdout, "");
    assert.ok(ambiguous.stderr.includes("ambiguous"), ambiguous.stderr);
  } finally { await shell.dispose(); }
});
