import { writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { run } from "./test-helpers.js";

test("retained split inputs reject oversized backend reads before creating output", async t => {
  const fs = createMemoryFuseFileSystem(), core = fs;
  await writeFuseFile(fs, "/input", Buffer.from("input"));
  let released = 0, reads = 0;
  const release = core.release;
  t.mock.method(core, "read", async (...args: Parameters<typeof core.read>) => new Uint8Array(reads++ === 0 ? args[3] + 1 : 0));
  t.mock.method(core, "release", async (...args: Parameters<typeof release>) => { released++; await release(...args); });
  const result = await run(["-b", "2", "/input"], "", { limits: { maxChunkBytes: 2 } }, { fs });
  assert.notEqual(result.exitCode, 0, result.stderr);
  assert.equal(released, 1);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input"]);
});
