import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { runMetadata } from "./helpers.js";

test("default metadata install compares without requiring host identity", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Uint8Array.of(255, 0, 128, 65, 10);
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/source", bytes);
  await writeFuseFile(fs, "/work/target", bytes, { mode: 0o755 });
  const before = await statFusePath(fs, "/work/target");

  const result = await runMetadata("install", ["-Cv", "source", "target"], fs);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "removed 'target'\n'source' -> 'target'\n", ""]);
  assert.deepEqual(await readFuseFile(fs, "/work/target"), bytes);
  const after = await statFusePath(fs, "/work/target");
  assert.notEqual(after.ino, before.ino);
  assert.equal(after.mode! & 0o7777, 0o755);
});
