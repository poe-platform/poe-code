import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ddCommands } from "../../src/commands/dd/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled dd preserves byte paths through direct execution and substitution", async t => {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => new TextEncoder().encode(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
  };
  const shell = new Shell({ fs }).use(ddCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const input = new BytePath(Uint8Array.of(47, 255));
  const output = new BytePath(Uint8Array.of(47, 254));
  const data = Uint8Array.of(65, 255);
  await writeFuseFile(fs, input, data);
  for (const command of ["dd if=$'\\xff' of=$'\\xfe' status=none", "result=$(dd if=$'\\xff' of=$'\\xfe' status=none)"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, output), data);
    assert.deepEqual(await readFuseFile(fs, input), data);
  }
});
