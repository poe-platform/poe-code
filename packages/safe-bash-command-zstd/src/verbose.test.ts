import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { chunks, run } from "./helpers.js";

// Recorded with Zstandard CLI v1.5.7; this portable codec uses 32-bit pointers.
const banner = "*** Zstandard CLI (32-bit) v1.5.7, by Yann Collet ***\n";
const frame = Buffer.from("28b52ffd240319000068690a343d5092", "hex");

test("verbose compression and decompression report bytes without changing stdout", async () => {
  const plain = Buffer.from("hi\n");
  const encoded = await run("zstd", ["-vc"], chunks(plain));
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  assert.equal(encoded.stderr, banner + "/*stdin*\\            :533.33%   (     3 B =>     16 B, /*stdout*\\) \n");
  const decoded = await run("unzstd", ["-vc"], chunks(encoded.stdout));
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.deepEqual(decoded.stdout, plain);
  assert.equal(decoded.stderr, banner + "/*stdin*\\            : 3 bytes \n");
  for (const args of [["-c"], ["-qvc"], ["-vqc"]]) {
    const quiet = await run("zstd", args, chunks(plain));
    assert.equal(quiet.exitCode, 0, quiet.stderr);
    assert.equal(quiet.stderr, "");
    assert.deepEqual(quiet.stdout, encoded.stdout);
  }
});

test("verbose listing reports frame metadata and checksum", async () => {
  const seed = await run("zstd", ["--help"]);
  await writeFuseFile(seed.fs, "/a.zst", frame);
  const result = await run("zstd", ["-lv", "a.zst"], chunks(), { fs: seed.fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, banner);
  assert.equal(result.stdout.toString(), "a.zst \n# Zstandard Frames: 1\nDictID: 0\nWindow Size: 3 B (3 B)\nCompressed Size: 16 B (16 B)\nDecompressed Size: 3 B (3 B)\nRatio: 0.1875\nCheck: XXH64 92503d34\n\n");
});

// Recorded with Zstandard CLI v1.5.7: "first\n" and skippable "comment" metadata.
const first = Buffer.from("28b52ffd240631000066697273740ac316ad2c", "hex");
const skip = Buffer.from("502a4d1807000000636f6d6d656e74", "hex");
for (const [name, parts, frames, skips, compressed, uncompressed, window, ratio, check] of [
  ["single", [first], 1, 0, 19, 6, 6, "0.3158", "XXH64 2cad16c3"],
  ["before", [skip, first], 1, 1, 34, 6, 6, "0.1765", "XXH64 2cad16c3"],
  ["after", [first, skip], 1, 1, 34, 6, 6, "0.1765", "XXH64 2cad16c3"],
  ["both", [skip, first, skip], 1, 2, 49, 6, 6, "0.1224", "XXH64 2cad16c3"],
  ["skip-only", [skip], 0, 1, 15, 0, 0, "0.0000", "None"],
  ["two", [first, skip, first], 2, 1, 53, 12, 6, "0.2264", "XXH64"],
] as const) {
  test(`verbose listing preserves checksum and metadata: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = Buffer.concat(parts);
    await writeFuseFile(fs, "/a.zst", bytes);
    const result = await run("zstd", ["-lv", "a.zst"], chunks(), { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, banner);
    assert.equal(result.stdout.toString(), `a.zst \n# Zstandard Frames: ${frames}\n`
      + (skips ? `# Skippable Frames: ${skips}\n` : "")
      + `DictID: 0\nWindow Size: ${window} B (${window} B)\n`
      + `Compressed Size: ${compressed} B (${compressed} B)\n`
      + `Decompressed Size: ${uncompressed} B (${uncompressed} B)\n`
      + `Ratio: ${ratio}\nCheck: ${check}\n\n`);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a.zst")), bytes);
  });
}

test("version and extended help return without reading stdin for every alias", async () => {
  for (const command of ["zstd", "unzstd", "zstdcat"]) for (const flag of ["--version", "-V", "-H"]) {
    const result = await run(command, [flag], (async function* () { assert.fail("must not read stdin"); yield frame; })());
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    if (flag === "-H") assert.ok(result.stdout.toString().includes("--verbose"));
    else assert.equal(result.stdout.toString(), banner);
  }
});

test("environment levels reach the codec and unsupported thread defaults fail before output", async () => {
  const input = Buffer.from("environment compression level\n".repeat(40));
  const fromEnv = await run("zstd", ["-c"], chunks(input), { env: { ZSTD_CLEVEL: "-5" } });
  const explicit = await run("zstd", ["--fast=5", "-c"], chunks(input));
  assert.equal(fromEnv.exitCode, 0, fromEnv.stderr);
  assert.deepEqual(fromEnv.stdout, explicit.stdout);
  const rejected = await run("zstd", ["-c"], chunks(input), { env: { ZSTD_NBTHREADS: "2" } });
  assert.equal(rejected.exitCode, 2);
  assert.equal(rejected.stdout.length, 0);
  const override = await run("zstd", ["-c", "-T1"], chunks(input), { env: { ZSTD_NBTHREADS: "2" } });
  assert.equal(override.exitCode, 0, override.stderr);
});

test("verbose file summaries follow successful publication and failures preserve sources", async () => {
  const seed = await run("zstd", ["--help"]);
  await writeFuseFile(seed.fs, "/a", Buffer.from("hi\n"));
  const compressed = await run("zstd", ["-v", "a"], chunks(), { fs: seed.fs });
  assert.equal(compressed.exitCode, 0, compressed.stderr);
  assert.equal(compressed.stdout.length, 0);
  assert.ok(compressed.stderr.includes("533.33%"));
  const rejected = await run("zstd", ["-v", "--rm", "a"], chunks(), { fs: seed.fs });
  assert.equal(rejected.exitCode, 1);
  assert.ok(!rejected.stderr.includes("533.33%"));
  const decoded = await run("unzstd", ["-vc", "a.zst"], chunks(), { fs: seed.fs });
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.stdout.toString(), "hi\n");
});

test("malformed environment defaults warn without corrupting compressed output", async () => {
  const result = await run("zstd", ["-c"], chunks(Buffer.from("hi\n")), {
    env: { ZSTD_CLEVEL: "bad", ZSTD_NBTHREADS: "bad" },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "Ignore environment variable setting ZSTD_CLEVEL=bad: not a valid integer value \n"
    + "Ignore environment variable setting ZSTD_NBTHREADS=bad: not a valid unsigned value \n");
  const decoded = await run("unzstd", ["-c"], chunks(result.stdout));
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.stdout.toString(), "hi\n");
});
