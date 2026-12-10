import { linkFusePath, mkdirFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { run, snapshot } from "./helpers.js";

test("stat types/link-follow/aliases format metadata without namespace mutation", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work", { mode: 0o755 });
  await writeFuseFile(fs, "/work/-literal space", Uint8Array.of(0, 255, 10), { mode: 0o640 });
  await writeFuseFile(fs, "/work/empty", new Uint8Array(), { mode: 0o644 });
  await symlinkFusePath(fs, "-literal space", "/work/link");
  await symlinkFusePath(fs, "absent", "/work/dangling");
  await linkFusePath(fs, "/work/-literal space", "/work/alias");
  const before = await snapshot(fs);
  for (const follow of [false, true]) for (const name of ["-literal space", "empty", "link", "alias", "."]) {
    const args = [...follow ? ["-L"] : [], "-c%N:%F:%s:%a:%A:%i:%h", "--", name];
    const actual = await run("stat", args, fs, {}, { env: { QUOTING_STYLE: "literal" } });
    assert.equal(actual.exitCode, 0, actual.stderr);
    const info = await (follow ? statFusePath(fs, `/work/${name}`) : statFusePath(fs, `/work/${name}`, {followFinal:false}));
    const type = info.type === "directory" ? "directory" : info.type === "symlink" ? "symbolic link" : info.size === 0n ? "regular empty file" : "regular file";
    const access = info.type === "directory" ? "drwxr-xr-x" : info.type === "symlink" ? "lrwxrwxrwx" : name === "empty" ? "-rw-r--r--" : "-rw-r-----";
    const label = info.type === "symlink" ? `${name} -> -literal space` : name;
    assert.equal(actual.stdout.toString(), `${label}:${type}:${info.size}:${(info.mode! & 0o7777).toString(8)}:${access}:${info.ino}:${info.nlink}\n`, `${name} ${follow}`);
    assert.equal(actual.stderr, "");
  }
  assert.deepEqual(await snapshot(fs), before);
  assert.equal((await statFusePath(fs, "/work/alias")).ino, (await statFusePath(fs, "/work/-literal space")).ino);
});

test("stat missing/dangling operands preserve later output, typed API errors and all entries", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/file", Uint8Array.of(3, 2, 1));
  await symlinkFusePath(fs, "absent", "/work/dangling");
  const before = await snapshot(fs);
  for (const follow of [false, true]) {
    const args = [...follow ? ["-L"] : [], "-c%n:%F", "missing", "dangling", "file"];
    const actual = await run("stat", args, fs);
    assert.equal(actual.exitCode, 1);
    assert.equal(actual.stdout.toString(), `${follow ? "" : "dangling:symbolic link\n"}file:regular file\n`);
    assert.match(actual.stderr, /missing/u);
    assert.match(actual.stderr, /no such|not found|ENOENT/iu);
    if (follow) assert.match(actual.stderr, /dangling/u);
  }
  await assert.rejects(statFusePath(fs, "/work/dangling"), error => error instanceof FsError && error.code === "ENOENT");
  assert.deepEqual(await snapshot(fs), before);
});
