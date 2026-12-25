import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { evalSyncFile } from "./index.js";
import { run } from "./helpers.js";

// Recorded file/libmagic 5.45 outputs for a file containing "hello\n".
for (const [args, expected] of [
  [["--mime-t"], "a: text/plain\n"],
  [["--mime-enc"], "a: us-ascii\n"],
  [["--brie"], "ASCII text\n"],
  [["--mime"], "a: text/plain; charset=us-ascii\n"],
  [["--sep==>"], "a=> ASCII text\n"],
  [["--sep", "=>"], "a=> ASCII text\n"],
  [["--files-f", "names"], "a: ASCII text\n"],
] as const) {
  test(`long option ${args.join(" ")} matches the reference`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = Buffer.from("hello\n");
    await writeFuseFile(fs, "/a", bytes);
    await writeFuseFile(fs, "/names", Buffer.from("a\n"));
    const operands = args[0] === "--files-f" ? [] : ["a"];
    const result = await run([...args, ...operands], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
    assert.equal(evalSyncFile(undefined, [...args, ...operands], name => name === "names" ? Buffer.from("a\n") : bytes, () => "file"), expected);
  });
}

test("ambiguous, unknown and unsupported long options remain rejected", async () => {
  for (const option of ["--mi", "--mime-", "--no", "--p", "--pr", "--d", "--e", "--ex", "--unknown", "--uncomp", "--magic-f", "--mime-t=yes", "--sep"]) {
    const args = option === "--sep" ? [option] : [option, "-"];
    const result = await run(args, {}, { stdin: toByteSource("hello\n") });
    assert.equal(result.exitCode, 2, option);
    assert.equal(result.stdout, "", option);
    assert.notEqual(result.stderr, "", option);
    assert.equal(evalSyncFile(Buffer.from("hello\n"), args), undefined, option);
  }
});

test("the end-of-options marker preserves prefix-looking filenames", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/--brie", Buffer.from("hello\n"));
  const result = await run(["--", "--brie"], {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "--brie: ASCII text\n");
});
