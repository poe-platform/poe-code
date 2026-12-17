import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "./helpers.js";

test("zstd force retains the regular-file boundary, including stdout", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from("retained input\n");
  await writeFuseFile(fs, "/input", input);
  await symlinkFusePath(fs, "/input", "/link");
  await mkdirFusePath(fs, "/directory");
  for (const path of ["/link", "/directory"]) {
    for (const flags of [["-f", "--rm"], ["-fc"]]) {
      const result = await run("zstd", [...flags, path], chunks(), { fs });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /regular, non-symlink file/);
      assert.equal(result.stdout.length, 0);
      await assert.rejects(statFusePath(fs, path + ".zst"), { code: "ENOENT" });
    }
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
  assert.equal((await statFusePath(fs, "/link", { followFinal: false })).type, "symlink");
  const encoded = await run("zstd", ["-fc", "/input"], chunks(), { fs });
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  const decoded = await run("zstdcat", [], chunks(encoded.stdout));
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.deepEqual(decoded.stdout, input);
});

test("zstd rejects sparse output explicitly and preserves zero bytes with no-sparse", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.alloc(8192);
  input[4096] = 42;
  const encoded = await run("zstd", ["-c"], chunks(input));
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  await writeFuseFile(fs, "/input.zst", encoded.stdout);
  const unsupported = await run("unzstd", ["--sparse", "--rm", "/input.zst"], chunks(), { fs });
  assert.equal(unsupported.exitCode, 2);
  assert.match(unsupported.stderr, /sparse/);
  assert.equal(unsupported.stdout.length, 0);
  await assert.rejects(statFusePath(fs, "/input"), { code: "ENOENT" });
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.zst")), encoded.stdout);
  const decoded = await run("unzstd", ["--no-sparse", "/input.zst"], chunks(), { fs });
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.stdout.length, 0);
  assert.equal(decoded.stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
});

test("zstd file output preserves source metadata in both directions", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from("metadata survives zstd\n");
  await writeFuseFile(fs, "/input", input);
  await setattrFusePath(fs, "/input", { mode: 0o640, atimeNs: 123456789n, mtimeNs: 987654321n });
  const source = await statFusePath(fs, "/input");
  for (const [args, path] of [[ ["/input"], "/input.zst" ], [ ["-df", "--rm", "/input.zst"], "/input" ]] as const) {
    const result = await run("zstd", args, chunks(), { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.length, 0);
    assert.equal(result.stderr, "");
    const output = await statFusePath(fs, path);
    for (const key of ["mode", "atimeNs", "mtimeNs", "uid", "gid"] as const) assert.equal(output[key], source[key], key);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
  await assert.rejects(statFusePath(fs, "/input.zst"), { code: "ENOENT" });
});
