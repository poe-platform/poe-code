import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { xxdCommands } from "../../src/commands/xxd/index.js";

test("published xxd seeks shared redirected stdin and preserves its unread tail", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode("abcdefghij");
  await writeFuseFile(fs, "/input", bytes);
  const shell = new Shell({ fs, cwd: "/" }).use(xxdCommands()).use(printfCommands());
  try {
    const result = await shell.exec("{ read -N 4 prefix; xxd -p -s 2 -l 2; xxd -p -s +2 -l 2; xxd -p -s +-2 -l 1; read -N 3 tail; printf '%s' \"$tail\"; } < /input");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "6364\n6768\n67\nhij");
    const eof = await shell.exec("xxd -p -s -2 < /input");
    assert.equal(eof.exitCode, 0, eof.stderr);
    assert.equal(eof.stderr, "");
    assert.equal(eof.stdout, "696a\n");
    const pipe = await shell.exec("printf abcdef | xxd -p -s 2 -l 2");
    assert.equal(pipe.exitCode, 0, pipe.stderr);
    assert.equal(pipe.stderr, "");
    assert.equal(pipe.stdout, "6364\n");
    assert.deepEqual(await readFuseFile(fs, "/input"), bytes);
  } finally {
    await shell.dispose();
  }
});
