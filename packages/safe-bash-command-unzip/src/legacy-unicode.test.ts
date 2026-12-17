import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "safe-bash-contracts";
import { createUnzipCommand } from "./index.js";
import reference from "./fixtures/legacy-unicode.json" with { type: "json" };

async function run(fs: FuseFileSystem, args: string[]) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createUnzipCommand().execute({
    command: "unzip", args, fs, cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { throw new Error("unexpected stdin"); } },
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

test("unzip lists, selects and extracts ambiguous DOS filenames as CP437", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const archive = Buffer.from(reference.dos.archive, "base64");
  await writeFuseFile(fs, "/work/sample.zip", archive);
  assert.deepEqual(await run(fs, ["-Z1", "sample.zip"]), { exitCode: 0, stdout: reference.dos.name + "\n", stderr: "" });
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["sample.zip"]);
  assert.deepEqual(await run(fs, ["-oq", "sample.zip", reference.dos.name]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, `/work/${reference.dos.name}`)).toString(), reference.dos.data);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/sample.zip")), archive);
  await assert.rejects(readFuseFile(fs, "/work/é.txt"));
});

test("unzip retains original entry comments like Info-ZIP when Unicode comment extras exist", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const archive = Buffer.from(reference.unicodeComment.archive, "base64");
  await writeFuseFile(fs, "/work/sample.zip", archive);
  for (const mode of ["-l", "-v", "-Zv"]) {
    const result = await run(fs, [mode, "sample.zip"]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.split("\n").includes(reference.unicodeComment.comment));
    assert.ok(!result.stdout.includes("é😀"));
  }
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["sample.zip"]);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/sample.zip")), archive);
});
