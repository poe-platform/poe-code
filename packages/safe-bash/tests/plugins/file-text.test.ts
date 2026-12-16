import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { fileCommands } from "../../src/commands/file/index.js";

test("bundled file command recognizes encoded text and source through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from("fffe000068000000690000000a000000", "hex");
  await writeFuseFile(fs, "/input.bin", bytes);
  const shell = new Shell({ fs }).use(fileCommands());
  try {
    const encoded = await shell.exec("file -bi /input.bin");
    assert.equal(encoded.exitCode, 0); assert.equal(encoded.stderr, "");
    assert.equal(encoded.stdout, "text/plain; charset=utf-32le\n");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.bin")), bytes);
    const source = await shell.exec("file -bi -", { stdin: '#!/usr/bin/perl\nprint "hello";\n' });
    assert.equal(source.exitCode, 0); assert.equal(source.stderr, "");
    assert.equal(source.stdout, "text/x-perl; charset=us-ascii\n");
  } finally { await shell.dispose(); }
});
