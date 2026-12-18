import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bzip2Commands } from "../../src/commands/bzip2/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

const plain = new TextEncoder().encode("archive member\n");

test("bundled bzip2 changes from integrity testing to decompression", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(bzip2Commands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/archive", plain);
  const compressed = await shell.exec("bzip2 /archive");
  assert.equal(compressed.exitCode, 0, compressed.stderr);
  const tested = await shell.exec("bzip2 -dt /archive.bz2");
  assert.equal(tested.exitCode, 0, tested.stderr);
  assert.equal(tested.stdout, "");
  await assert.rejects(statFusePath(fs, "/archive"), { code: "ENOENT" });
  const decoded = await shell.exec("bzip2 -td /archive.bz2");
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.deepEqual(await readFuseFile(fs, "/archive"), plain);
  await assert.rejects(statFusePath(fs, "/archive.bz2"), { code: "ENOENT" });
  const piped = await shell.exec("bzip2 -c | bzip2 --test --decompress", { stdin: "archive member\n" });
  assert.equal(piped.exitCode, 0, piped.stderr);
  assert.equal(piped.stdout, "archive member\n");
});

test("bundled bzip2 retains its decoded budget after switching from test mode", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(bzip2Commands({ maxDecodedBytes: plain.length - 1 }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/archive", plain);
  const compressed = await shell.exec("bzip2 /archive");
  assert.equal(compressed.exitCode, 0, compressed.stderr);
  const archive = await readFuseFile(fs, "/archive.bz2");
  const existing = new TextEncoder().encode("existing output");
  await writeFuseFile(fs, "/archive", existing);
  const decoded = await shell.exec("bzip2 -tdf /archive.bz2");
  assert.equal(decoded.exitCode, 1, decoded.stderr);
  assert.ok(decoded.stderr.includes("decoded byte limit"), decoded.stderr);
  assert.deepEqual(await readFuseFile(fs, "/archive.bz2"), archive);
  assert.deepEqual(await readFuseFile(fs, "/archive"), existing);
});
