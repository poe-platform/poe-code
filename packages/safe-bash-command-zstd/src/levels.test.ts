import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "./helpers.js";

const input = Buffer.from("Zstandard selectable speed and compression ratio\n".repeat(12));
for (const args of [["-9"], ["-10"], ["--ultra", "-22"], ["--fast=5"]]) {
  test(`zstd ${args.join(" ")} publishes a decodable file and preserves its source`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", input);
    const compressed = await run("zstd", [...args, "/input"], chunks(), { fs });
    assert.equal(compressed.exitCode, 0, compressed.stderr);
    assert.equal(compressed.stdout.length, 0);
    assert.equal(compressed.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
    const encoded = await readFuseFile(fs, "/input.zst");
    const decoded = await run("unzstd", ["-c"], chunks(encoded));
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stderr, "");
    assert.deepEqual(decoded.stdout, input);
  });
}

test("zstd caps levels without --ultra and respects quiet warnings", async () => {
  const normal = await run("zstd", ["-19c"], chunks(input));
  for (const quiet of [false, true]) {
    const capped = await run("zstd", ["-20c", ...(quiet ? ["-q"] : [])], chunks(input));
    assert.equal(capped.exitCode, 0, capped.stderr);
    assert.equal(capped.stderr, quiet ? "" : "Warning : compression level higher than max, reduced to 19 \n");
    assert.deepEqual(capped.stdout, normal.stdout);
  }
});

test("zstd invalid fast acceleration leaves the filesystem untouched", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", input);
  const result = await run("zstd", ["--fast=0", "/input"], chunks(), { fs });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.includes("invalid fast acceleration"));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
  await assert.rejects(readFuseFile(fs, "/input.zst"), { code: "ENOENT" });
});

test("zstd help advertises ordinary, ultra, and fast levels", async () => {
  const result = await run("zstd", ["--help"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  for (const option of ["-1..-19", "--ultra", "--fast[=NUM]"]) assert.ok(result.stdout.toString().includes(option));
  assert.equal(result.stdout.toString().includes("unsupported"), false);
});
