import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { run } from "./test-helpers.js";

test("gzip and gunzip save and restore file names and timestamps through the command entry points", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/original.txt", Buffer.from("hello\n"));
  await setattrFusePath(fs, "/original.txt", { mtimeNs: 1234567890000000000n });
  const compressed = await run("gzip", ["original.txt"], undefined, { fs });
  assert.equal(compressed.exitCode, 0, compressed.stderr);
  assert.equal(compressed.stdout.length, 0);
  assert.equal(compressed.stderr, "");
  const bytes = await readFuseFile(fs, "/original.txt.gz");
  await writeFuseFile(fs, "/renamed.gz", bytes);
  await assert.rejects(statFusePath(fs, "/original.txt"), { code: "ENOENT" });
  const restored = await run("gunzip", ["--name", "renamed.gz"], undefined, { fs });
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.equal(restored.stderr, "");
  assert.equal(restored.stdout.length, 0);
  assert.equal((await statFusePath(fs, "/original.txt")).mtimeNs, 1234567890000000000n);
  assert.equal(Buffer.from(await readFuseFile(fs, "/original.txt")).toString(), "hello\n");
  await assert.rejects(statFusePath(fs, "/renamed.gz"), { code: "ENOENT" });
  const streamed = await run("zcat", ["-N", "original.txt.gz"], undefined, { fs });
  assert.equal(streamed.exitCode, 0, streamed.stderr);
  assert.equal(streamed.stdout.toString(), "hello\n");
  assert.equal(streamed.stderr, "");
});
