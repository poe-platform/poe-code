import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { chunks, run } from "./helpers.js";

// Documented bzip2 1.0.8 -f decompression passes unrecognized data through.
test("bzip2 -df copies a plain file to .out and removes the input", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from("plain input\n");
  await writeFuseFile(fs, "/plain", input);
  const result = await run("bzip2", ["-df", "/plain"], chunks(), { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr, "bzip2: Can't guess original name for /plain -- using /plain.out\n");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/plain.out")), input);
  await assert.rejects(statFusePath(fs, "/plain"), { code: "ENOENT" });
});

test("bunzip2 -f passes implicit stdin through without requiring -c", async () => {
  const input = Buffer.from("plain input\n");
  const result = await run("bunzip2", ["-f"], chunks(input));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdout, input);
});
