import { mkdirFusePath, readFuseDirectory, readFuseFile, resolveFusePath, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

import { FsError } from "../../../../src/contracts/index.js";
import { run } from "../helpers.js";

const sentinel = Uint8Array.of(0, 255, 10);

for (const input of [
  { name: "directory04755 +2000", measured: 0o4755, mode: "+2000", requested: 0o6755, umask: 0o022 },
  { name: "directory0051 ug+s", measured: 0o051, mode: "ug+s", requested: 0o6051, umask: 0 },
]) test(`memory chmod preserves requested setid bits: ${input.name}`, async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work/directory", { recursive: true });
  await writeFuseFile(memory, "/work/sentinel", sentinel);
  await setattrFusePath(memory, "/work/directory", {mode:input.measured});
  const result = await run("chmod", ["--", input.mode, "directory"], memory, { umask: input.umask });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdout, Buffer.alloc(0));
  assert.equal(result.stderr, "");
  assert.equal((await statFusePath(memory, "/work/directory")).mode! & 0o7777, input.requested);
  assert.deepEqual(await readFuseFile(memory, "/work/sentinel"), sentinel);
  assert.deepEqual((await readFuseDirectory(memory, "/work")).map(entry => Buffer.from(entry.name).toString()).sort(), ["directory", "sentinel"]);
});

test("search-permission failure preserves typed EACCES, diagnostics and child metadata/bytes", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work/blocked", { recursive: true });
  await writeFuseFile(memory, "/work/blocked/file", sentinel, { mode: 0o600 });
  const inspection = { ...memory };
  const before = await statFusePath(inspection, "/work/blocked/file", { followFinal: false });
  const failure = new FsError("EACCES", { syscall: "lookup", path: "/work/blocked/file" });
  const lookup = memory.lookup;
  memory.lookup = async (...args) => {
    if (new TextDecoder().decode(args[1]) === "file") throw failure;
    return lookup(...args);
  };
  await assert.rejects(resolveFusePath(memory, "/work/blocked/file"), error => {
    assert.equal(error, failure);
    assert.ok(error instanceof FsError);
    assert.equal(error.code, "EACCES");
    assert.equal(error.path, "/work/blocked/file");
    return true;
  });
  const actual = await run("chmod", ["--", "644", "blocked/file"], memory);
  assert.equal(actual.exitCode, 1);
  assert.deepEqual(actual.stdout, Buffer.alloc(0));
  assert.equal(actual.stderr, "chmod: EACCES: permission denied, lookup '/work/blocked/file'\n");
  assert.deepEqual(await statFusePath(inspection, "/work/blocked/file", { followFinal: false }), before);
  assert.deepEqual(await readFuseFile(inspection, "/work/blocked/file"), sentinel);
});
