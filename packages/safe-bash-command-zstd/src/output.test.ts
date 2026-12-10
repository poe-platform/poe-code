import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { chunks, run } from "./helpers.js";

for (const attached of [false, true]) {
  test(`zstd selects compression and decompression filenames (${attached ? "attached" : "separate"} -o)`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/f", Buffer.from("hello\n"));
    const output = (name: string) => attached ? [`-o${name}`] : ["-o", name];
    const encoded = await run("zstd", ["-q", "f", ...output("out.zst")], chunks(), { fs: fs, cwd: "/work" });
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    assert.equal(encoded.stdout.length, 0);
    assert.equal(encoded.stderr, "");
    const decoded = await run("zstd", ["-q", "-d", "out.zst", ...output("back")], chunks(), { fs: fs, cwd: "/work" });
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stdout.length, 0);
    assert.equal(decoded.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/back")).toString(), "hello\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/f")).toString(), "hello\n");
    assert.ok((await readFuseFile(fs, "/work/out.zst")).length > 0);
  });
}

test("zstd selected output preserves existing files and rejects source aliases even with force", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/f", Buffer.from("hello\n"));
  await writeFuseFile(fs, "/out", Buffer.from("keep me"));
  const collision = await run("zstd", ["/f", "-o", "/out"], chunks(), { fs: fs });
  assert.equal(collision.exitCode, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "keep me");
  const same = await run("zstd", ["-f", "/f", "-o", "/f"], chunks(), { fs: fs });
  assert.equal(same.exitCode, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/f")).toString(), "hello\n");
  const forced = await run("zstd", ["-f", "/f", "-o", "/out"], chunks(), { fs: fs });
  assert.equal(forced.exitCode, 0, forced.stderr);
  const decoded = await run("zstd", ["-d", "/out", "-o", "/back"], chunks(), { fs: fs });
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/back")).toString(), "hello\n");
});

test("zstd rejects a missing output argument before processing input", async () => {
  const result = await run("zstd", ["-o"]);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /requires an argument/);
  assert.equal(result.stdout.length, 0);
});

test("zstd writes stdin to a selected file and decodes to explicit stdout", async () => {
  const fs = createMemoryFuseFileSystem();
  const encoded = await run("zstd", ["--rm", "-o", "/encoded"], chunks(Buffer.from("hello\n")), { fs: fs });
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  assert.equal(encoded.stdout.length, 0);
  const decoded = await run("zstd", ["-d", "/encoded", "-o", "-"], chunks(), { fs: fs });
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.stdout.toString(), "hello\n");
});

test("zstd refuses multiple inputs sharing a selected output before writing", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", Buffer.from("first"));
  await writeFuseFile(fs, "/second", Buffer.from("second"));
  const result = await run("zstd", ["-f", "/first", "/second", "-o", "/out"], chunks(), { fs: fs });
  assert.equal(result.exitCode, 1);
  await assert.rejects(statFusePath(fs, "/out"));
});
