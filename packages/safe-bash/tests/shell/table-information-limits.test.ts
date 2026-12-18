import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import "../../src/shell/sync-extra-evaluators.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { commCommands } from "../../src/commands/comm/index.js";

test("bundled comm enforces information budgets before redirecting output", async t => {
  for (const [limits, label] of [
    [{ maxArgumentBytes: 1, maxOutputBytes: 1 }, "argument"],
    [{ maxOutputBytes: 1 }, "output"],
  ] as const) {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(commCommands({ limits }));
    t.after(() => shell.dispose());
    await writeFuseFile(fs, "/result", new TextEncoder().encode("old output"));
    const result = await shell.exec("comm --help > /result");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `comm: EFBIG: table-text ${label} limit exceeded\n`);
    assert.deepEqual(await readFuseFile(fs, "/result"), new Uint8Array());
  }
});

test("bundled comm retains version output at the exact budget", async t => {
  const output = "comm (safe-bash virtual implementation)\n";
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(commCommands({
    limits: { maxArgumentBytes: 9, maxOutputBytes: new TextEncoder().encode(output).length },
  }));
  t.after(() => shell.dispose());
  const result = await shell.exec("comm --version");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, output);
  assert.equal(result.stderr, "");
});
