import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "../tests/helpers.js";

test("xz publishes one stream with selected filter chains and xzcat decodes it", async () => {
  const plain = Buffer.from("hello world");
  const encoded = await run("xz", ["-c", "--filters1=delta lzma2:dict=1MiB", "--filters9=riscv lzma2:dict=1MiB", "--block-list=1:4,9:0"], chunks(plain));
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  assert.equal(encoded.stderr, "");
  // XZ Utils 5.8.3 -T1: one stream, two Blocks with distinct filter IDs.
  assert.equal(encoded.stdout.toString("hex"), "fd377a585a000004e6d6b44602010301002101104c85a70701000368fd070000d010b07a302ff1a802010b00210110005e9339b80100066f20776f726c640000b7c2e733059bc4ab00021c041f0700002cfb1c7eb1c467fb020000000004595a");
  const decoded = await run("xzcat", [], chunks(encoded.stdout));
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.deepEqual(decoded.stdout, plain);
});

test("unxz accepts a recorded raw RISC-V chain and file errors preserve the source", async () => {
  const plain = Buffer.from("ef008000".repeat(16), "hex");
  // XZ Utils 5.8.3 --format=raw --riscv=start=16 --lzma2=dict=1MiB.
  const raw = Buffer.from("e0003f00245d0077802c1908610c1b749b352ba6b16b5fd23bbeda8a870d96d3dae5aaa6b5908dde26000000", "hex");
  const decoded = await run("unxz", ["-c", "--format=raw", "--riscv=start=16", "--lzma2=dict=1MiB"], chunks(raw));
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.deepEqual(decoded.stdout, plain);

  const { fs } = decoded;
  await writeFuseFile(fs, "/data", plain);
  const failed = await run("xz", ["--filters1=lzma2:dict=64MiB", "--block-list=4,1:4", "--memlimit=16MiB", "--no-adjust", "/data"], chunks(), { fs });
  assert.equal(failed.exitCode, 1);
  assert.match(failed.stderr, /memory limit/);
  assert.equal(failed.stdout.length, 0);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/data")), plain);
  await assert.rejects(readFuseFile(fs, "/data.xz"), { code: "ENOENT" });
});
