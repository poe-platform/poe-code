import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { nlCommands } from "../../src/commands/nl/index.js";

test("bundled nl preserves the current delimiter suffix", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(nlCommands());
  try {
    const result = await shell.exec("nl -w1 -s'|' -d abc -d x", { stdin: "a\nxbc\nb\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, new TextEncoder().encode("1|a\n\n  b\n"));
  } finally { await shell.dispose(); }
});
