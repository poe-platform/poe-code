import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem, Shell, sortCommands } from "../../src/index.js";

test("public sort combines stdin filename lists, parallel bounds and debug keys", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input file", Buffer.from("b 20\na 3\n"));
  const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(sortCommands());
  try {
    const result = await shell.exec("sort --files0-from=- --parallel=4 --debug -s -k2,2n", { stdin: "/input file\0" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "a 3\n  _\nb 20\n  __\n");
    assert.equal(result.stderr, "sort: text ordering performed using simple byte comparison\nsort: note numbers use '.' as a decimal point in this locale\n");
  } finally { await shell.dispose(); }
});

test("public sort preserves output on a short random source and repeats a valid seed", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/seed", new Uint8Array(15));
  await writeFuseFile(fs, "/output", Buffer.from("keep"));
  const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(sortCommands());
  try {
    const failed = await shell.exec("sort -R --random-source=/seed -o /output", { stdin: "a\nb\nc\n" });
    assert.equal(failed.exitCode, 2);
    assert.equal(failed.stdout, "");
    assert.equal(failed.stderr, "sort: '/seed': end of file\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "keep");
    await writeFuseFile(fs, "/seed", new Uint8Array(16).fill(17));
    const first = await shell.exec("sort -R --random-source=/seed", { stdin: "a\nb\nc\n" });
    const again = await shell.exec("sort -R --random-source=/seed", { stdin: "a\nb\nc\n" });
    assert.equal(first.exitCode, 0, first.stderr);
    assert.equal(again.exitCode, 0, again.stderr);
    assert.equal(first.stderr, "");
    assert.equal(again.stdout, first.stdout);
    assert.deepEqual(first.stdout.trimEnd().split("\n").sort(), ["a", "b", "c"]);
  } finally { await shell.dispose(); }
});
