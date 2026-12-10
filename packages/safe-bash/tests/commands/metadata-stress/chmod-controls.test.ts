import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { run } from "./helpers.js";

test("chmod verbose/changes/reference/error controls preserve bytes and aliases", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work");
  for (const fs of [memory]) {
    await writeFuseFile(fs, "/work/file", Uint8Array.of(0, 255, 13), { mode: 0o640 });
    await writeFuseFile(fs, "/work/reference", Uint8Array.of(8), { mode: 0o751 });
    await symlinkFusePath(fs, "reference", "/work/ref-link");
    await linkFusePath(fs, "/work/file", "/work/alias");
  }
  for (const args of [["-v", "600", "file"], ["-c", "600", "file"], ["--verbose", "600", "file"], ["--changes", "--reference=ref-link", "file"], ["-f", "644", "missing", "file"]]) {
    await run("chmod", args, memory);
    assert.equal((await statFusePath(memory, "/work/alias")).mode, (await statFusePath(memory, "/work/file")).mode);
    assert.deepEqual(await readFuseFile(memory, "/work/alias"), Uint8Array.of(0, 255, 13));
    assert.equal(await readlinkFusePath(memory, "/work/ref-link"), "reference");
    assert.deepEqual((await readFuseDirectory(memory, "/work")).map(entry => Buffer.from(entry.name).toString()).sort(), ["alias", "file", "ref-link", "reference"]);
  }
});

test("chmod root and unsupported traversal controls fail without namespace effects", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/file", Uint8Array.of(3), { mode: 0o640 });
  for (const args of [["-R", "777", "/"], ["-RL", "777", "/work"], ["-RH", "777", "/work"], ["-RP", "777", "/work"], ["--preserve-root", "-R", "777", "/"]]) {
    const result = await run("chmod", args, fs);
    assert.equal(result.exitCode, 1);
    assert.equal((await statFusePath(fs, "/work/file")).mode! & 0o777, 0o640);
    assert.deepEqual(await readFuseFile(fs, "/work/file"), Uint8Array.of(3));
  }
});
