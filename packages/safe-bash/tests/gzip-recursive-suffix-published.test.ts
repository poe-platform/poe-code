import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createGzipCommand } from "../src/commands/gzip/index.js";

test("bundled gzip silently skips compressed entries during recursion and compresses siblings", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/dir");
  const existing = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/dir/a.GZ", existing);
  await writeFuseFile(fs, "/dir/b", new TextEncoder().encode("hello\n"));
  const result = await createGzipCommand().execute({
    command: "gzip", args: ["-r", "dir"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected warning"); } },
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/dir/a.GZ"), existing);
  assert.equal(gunzipSync(await readFuseFile(fs, "/dir/b.gz")).toString(), "hello\n");
});
