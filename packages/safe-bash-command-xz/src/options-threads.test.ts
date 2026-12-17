import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "../tests/helpers.js";

const plain = Buffer.from("threadless xz\n");
// XZ Utils 5.8.3, XZ_THREADS=no, -0c -T2.
const encoded = Buffer.from("fd377a585a000004e6d6b446020021010c0000008f98419c01000d7468726561646c65737320787a0a000000828d177509573bee0001260e081be0041fb6f37d010000000004595a", "hex");

test("XZ accepts multithread requests through the threadless command runtime", async () => {
  const compressed = await run("xz", ["-0cT2", "-M16MiB"], chunks(plain));
  assert.equal(compressed.exitCode, 0, compressed.stderr);
  assert.equal(compressed.stderr, "");
  assert.deepEqual(compressed.stdout, encoded);
  for (const name of ["xz", "unxz", "xzcat", "lzma", "unlzma", "lzcat"]) {
    const decoded = await run(name, ["-dc", "--format=xz", "--threads=2", "--memlimit-mt-decompress=1"], chunks(encoded));
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stderr, "");
    assert.deepEqual(decoded.stdout, plain);
  }
});

test("XZ hard memory limits retain input and existing output with thread requests", async () => {
  const fs = (await run("xz", ["--help"])).fs;
  await writeFuseFile(fs, "/data.xz", encoded);
  await writeFuseFile(fs, "/data", plain);
  const failed = await run("unxz", ["-fT2", "-M", "1KiB", "/data.xz"], chunks(), { fs });
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.stdout.length, 0);
  assert.match(failed.stderr, /memory limit/);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/data.xz")), encoded);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/data")), plain);
  const invalid = await run("xz", ["-cT16385"], chunks(plain));
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout.length, 0);
});
