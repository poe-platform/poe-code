import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { chunks, run } from "./helpers.js";

// bzip2 1.0.8 preserves file dates, permissions and ownership where possible.
test("bzip2 and bunzip2 preserve source metadata while bzcat leaves the source intact", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("preserved metadata\n");
  await writeFuseFile(fs, "/input", input);
  await setattrFusePath(fs, "/input", { mode: 0o7640, atimeNs: 123000000000n, mtimeNs: 456000000000n });
  const original = await statFusePath(fs, "/input");

  const compressed = await run("bzip2", ["/input"], chunks(), { fs });
  assert.equal(compressed.exitCode, 0, compressed.stderr);
  assert.equal(compressed.stderr, "");
  assert.equal(compressed.stdout.length, 0);
  await assert.rejects(statFusePath(fs, "/input"), { code: "ENOENT" });
  const stat = await statFusePath(fs, "/input.bz2");
  for (const key of ["atimeNs", "mtimeNs", "mode", "uid", "gid"] as const) assert.equal(stat[key], original[key], key);

  const streamed = await run("bzcat", ["/input.bz2"], chunks(), { fs });
  assert.equal(streamed.exitCode, 0, streamed.stderr);
  assert.equal(streamed.stderr, "");
  assert.equal(streamed.stdout.toString(), "preserved metadata\n");
  assert.equal((await statFusePath(fs, "/input.bz2")).mtimeNs, stat.mtimeNs);

  const decompressed = await run("bunzip2", ["/input.bz2"], chunks(), { fs });
  assert.equal(decompressed.exitCode, 0, decompressed.stderr);
  assert.equal(decompressed.stderr, "");
  assert.equal(decompressed.stdout.length, 0);
  const restored = await statFusePath(fs, "/input");
  for (const key of ["mtimeNs", "mode", "uid", "gid"] as const) assert.equal(restored[key], original[key], key);
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
  await assert.rejects(statFusePath(fs, "/input.bz2"), { code: "ENOENT" });
});
