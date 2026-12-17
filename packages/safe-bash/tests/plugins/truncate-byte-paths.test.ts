import assert from "node:assert/strict";
import test from "node:test";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { truncateCommands } from "../../src/commands/truncate/index.js";

test("published truncate preserves raw filename bytes through shell arguments", async t => {
  const memory = createMemoryFuseFileSystem();
  // Model a byte-capable provider using UTF-8 keys in the memory provider.
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs = { ...memory,
    lookup: (...[parent, name, options]: Parameters<typeof memory.lookup>) => memory.lookup(parent, key(name), options),
    create: (...[parent, name, options]: Parameters<NonNullable<typeof memory.create>>) => memory.create!(parent, key(name), options),
  };
  const shell = new Shell({ fs, cwd: "/" }).use(truncateCommands());
  t.after(() => shell.dispose());
  const path = new BytePath(Uint8Array.of(47, 255));
  await writeFuseFile(fs, path, new TextEncoder().encode("abcd"));
  await writeFuseFile(fs, "/�", new TextEncoder().encode("untouched"));
  for (const [script, expected] of [
    ["truncate -s2 $'/\\xff'", "ab"],
    ["truncate -s+1 $'/\\xff'", "ab\0"],
  ] as const) {
    const result = await shell.exec(script);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), expected);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/�")), "untouched");
  }
  const reference = await shell.exec("truncate --reference=$'/\\xff' /copy");
  assert.deepEqual([reference.exitCode, reference.stdout, reference.stderr], [0, "", ""]);
  assert.deepEqual(await readFuseFile(fs, "/copy"), new Uint8Array(3));
});
