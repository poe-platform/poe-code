import { writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { chunks, run } from "./helpers.js";

for (const suffix of [".bz2", ".bz", ".tbz2", ".tbz"]) {
  for (const flag of ["-k", "-fk", "-c", "-fc"]) {
    test(`bzip2 ${flag} refuses named ${suffix} input`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from("already suffixed plaintext\n");
      const name = `/note${suffix}`;
      await writeFuseFile(fs, name, input);
      const result = await run("bzip2", [flag, name], undefined, { fs: fs });
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(result.stdout.length, 0);
      assert.ok(result.stderr.includes("already has"), result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, name)), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), [name.slice(1)]);
    });
  }
}

test("bzip2 refuses compressed named input but accepts the same bytes on stdin", async () => {
  const encoded = await run("bzip2", ["-c"], chunks(Buffer.from("payload\n")));
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.bz2", encoded.stdout);
  const named = await run("bzip2", ["-c", "a.bz2"], undefined, { fs: fs });
  assert.equal(named.exitCode, 1, named.stderr);
  assert.equal(named.stdout.length, 0);
  const stdin = await run("bzip2", ["-c"], chunks(encoded.stdout));
  assert.equal(stdin.exitCode, 0, stdin.stderr);
  assert.ok(stdin.stdout.length > 0);
});

for (const flag of ["-k", "-fk", "-c", "-fc"]) {
  test(`bzip2 ${flag} accepts uppercase .BZ2`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/note.BZ2", Buffer.from("payload\n"));
    const result = await run("bzip2", [flag, "note.BZ2"], undefined, { fs: fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(flag.includes("c") ? result.stdout.length > 0 : (await readFuseFile(fs, "/note.BZ2.bz2")).length > 0);
  });
}

test("bzip2 continues with valid operands after refusing a compressed suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/note.bz2", Buffer.from("refused\n"));
  await writeFuseFile(fs, "/plain", Buffer.from("accepted\n"));
  const result = await run("bzip2", ["-fk", "note.bz2", "plain"], undefined, { fs: fs });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok((await readFuseFile(fs, "/plain.bz2")).length > 0);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["note.bz2", "plain", "plain.bz2"]);
});
