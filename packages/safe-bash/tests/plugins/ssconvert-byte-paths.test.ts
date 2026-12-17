import assert from "node:assert/strict";
import test from "node:test";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ssconvertCommands } from "../../src/commands/ssconvert/index.js";

// Adapt directory names for the UTF-8 memory backend while retaining real
// shell argument expansion, FUSE handles and conditional output publication.
test("published ssconvert converts shell byte operands without replacement-name aliasing", async () => {
  const memory = createMemoryFuseFileSystem();
  const encode = (text: string) => new TextEncoder().encode(text);
  const key = (name: Uint8Array) => encode(Buffer.from(name).toString("hex"));
  const fs = { ...memory,
    lookup: ((parent, name, options) => memory.lookup(parent, key(name), options)) as typeof memory.lookup,
    create: ((parent, name, options) => memory.create!(parent, key(name), options)) as NonNullable<typeof memory.create>,
    publish: ((parent, name, source, options) => memory.publish!(parent, key(name), source, options)) as NonNullable<typeof memory.publish>
  };
  const shell = new Shell({ fs, cwd: "/" }).use(ssconvertCommands());
  const input = new BytePath(Uint8Array.of(47, 255, ...encode(".csv")));
  const output = new BytePath(Uint8Array.of(47, 254, ...encode(".csv")));
  const content = encode("name,value\nitem,42\n");
  try {
    await writeFuseFile(fs, input, content);
    await writeFuseFile(fs, "/�.csv", encode("keep\n"));
    const result = await shell.exec("ssconvert $'\\xff.csv' $'\\xfe.csv'");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.deepEqual(await readFuseFile(fs, output), content);
    assert.deepEqual(await readFuseFile(fs, input), content);
    assert.deepEqual(await readFuseFile(fs, "/�.csv"), encode("keep\n"));
  } finally { await shell.dispose(); await memory.destroy(); }
});
