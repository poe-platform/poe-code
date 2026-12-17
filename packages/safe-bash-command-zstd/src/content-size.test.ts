import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "./helpers.js";

const input = Buffer.from("hi\n");
const header = "Frames  Skips  Compressed  Uncompressed  Ratio  Check  Filename\n";
for (const args of [[], ["--no-content-size"], ["--no-content-size", "--content-size"]]) {
  test(`Zstd named-file compression ${args.join(" ")} retains size and ratio when enabled`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", input);
    const encoded = await run("zstd", [...args, "input"], chunks(), { fs });
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    assert.equal(encoded.stderr, "");
    assert.equal(encoded.stdout.length, 0);
    const listing = await run("zstd", ["-l", "input.zst"], chunks(), { fs });
    assert.equal(listing.exitCode, 0, listing.stderr);
    assert.equal(listing.stderr, "");
    assert.equal(listing.stdout.toString(), header + (args.length === 1
      ? "     1      0      16   B                       XXH64  input.zst\n"
      : "     1      0      16   B         3   B  0.188  XXH64  input.zst\n"));
    const decoded = await run("unzstd", ["-c", "input.zst"], chunks(), { fs });
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stderr, "");
    assert.deepEqual(decoded.stdout, input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input", "input.zst"]);
  });
}
test("Zstd pledges each named operand independently without leaking its size into stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", input);
  await writeFuseFile(fs, "/b", Buffer.from("b"));
  const result = await run("zstd", ["a", "b", "-"], chunks(Buffer.from("stdin")), { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout[4]! & 0xe0, 0);
  assert.equal((await readFuseFile(fs, "/a.zst"))[5], 3);
  assert.equal((await readFuseFile(fs, "/b.zst"))[5], 1);
});
