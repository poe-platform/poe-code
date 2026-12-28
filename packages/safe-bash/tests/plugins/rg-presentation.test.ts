import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rgCommands } from "../../src/commands/rg/index.js";

test("published rg presentation works through shell dispatch and redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("before\nhit hit\nafter\n");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(rgCommands());
  try {
    const pretty = await shell.exec("rg -p -H hit input > output");
    assert.equal(pretty.exitCode, 0, pretty.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "\x1b[0m\x1b[35minput\x1b[0m\n\x1b[0m\x1b[32m2\x1b[0m:\x1b[0m\x1b[1m\x1b[31mhit\x1b[0m \x1b[0m\x1b[1m\x1b[31mhit\x1b[0m\n");
    const locations = await shell.exec("rg --vimgrep hit input");
    assert.equal(locations.exitCode, 0, locations.stderr);
    assert.equal(locations.stdout, "input:2:1:hit hit\ninput:2:5:hit hit\n");
    const plain = await shell.exec("rg --color=never -n hit input");
    assert.equal(plain.exitCode, 0, plain.stderr);
    assert.equal(plain.stdout, "2:hit hit\n");
    const invalid = await shell.exec("rg --colors=match:fg:invalid hit input");
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /color/u);
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  } finally { await shell.dispose(); }
});

test("published rg replacement positions reset at each original input line", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("a a\nz\na a\n");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(rgCommands());
  try {
    const result = await shell.exec("rg -ob --column -r LONG a < input > output");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")),
      "1:1:0:LONG\n1:6:5:LONG\n3:1:6:LONG\n3:6:11:LONG\n");
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  } finally { await shell.dispose(); }
});
