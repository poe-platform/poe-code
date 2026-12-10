import { mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { runMetadata } from "./helpers.js";

const cases = [
  [0o644, "755", 0o755], [0o777, "a-rwx,u+rw", 0o600], [0o600, "ug+x", 0o710],
  [0o741, "o+g", 0o745], [0o740, "g=u,o=g", 0o777], [0o644, "a+X", 0o644],
  [0o744, "a+X", 0o755], [0o777, "a-x,a+X", 0o666, 0o777], [0o644, "u+x,g+X", 0o754, 0o744],
  [0o666, "=r", 0o444], [0o644, "u+t", 0o644], [0o644, "o+s", 0o644],
  [0o644, "+x", 0o755], [0o666, "-w", 0o466], [0o644, "u=rw+x", 0o744],
] as const;

test("chmod treats leading minus permissions as a mode for every operand", async () => {
  for (const [mode, expected] of [["-r", [0o333, 0o200]], ["-x", [0o666, 0o600]], ["-w", [0o577, 0o400]], ["-X", [0o666, 0o600]], ["-s", [0o777, 0o600]], ["-t", [0o777, 0o600]], ["-rwx", [0o022, 0]], ["-755", [0o022, 0]], ["-rx", [0o222, 0o200]], ["-r,u+x", [0o333, 0o300]]] as const) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/first", new Uint8Array(), { mode: 0o777 });
    await writeFuseFile(fs, "/work/second", new Uint8Array(), { mode: 0o600 });
    const result = await runMetadata("chmod", ["-v", mode, "first", "second"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await Promise.all(["first", "second"].map(async path => (await statFusePath(fs, `/work/${path}`)).mode! & 0o777)), expected);
  }
});

test("chmod recognizes minus modes after operands and preserves later options", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/600", new Uint8Array(), { mode: 0o777 });
  await writeFuseFile(fs, "/work/-r", new Uint8Array(), { mode: 0o777 });
  const result = await runMetadata("chmod", ["600", "-r", "-v"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/600")).mode! & 0o777, 0o333);
  assert.equal((await statFusePath(fs, "/work/-r")).mode! & 0o777, 0o777);
  assert.ok(result.stdout.includes("'600'"));
});

test("chmod rejects minus modes with reference and preserves literal reference arguments", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/reference", new Uint8Array(), { mode: 0o777 });
  await writeFuseFile(fs, "/work/-r", new Uint8Array(), { mode: 0o600 });
  const result = await runMetadata("chmod", ["--reference=reference", "-r"], fs);
  assert.equal(result.exitCode, 1);
  assert.equal((await statFusePath(fs, "/work/-r")).mode! & 0o777, 0o600);
  assert.equal((await runMetadata("chmod", ["--reference", "-r", "reference"], fs)).exitCode, 0);
  assert.equal((await statFusePath(fs, "/work/reference")).mode! & 0o777, 0o600);
  assert.equal((await runMetadata("chmod", ["--reference=reference", "--", "-r"], fs)).exitCode, 0);
});

for (const [initial, mode, expected] of cases) {
  test(`chmod mode ${initial.toString(8)} ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/file", Buffer.from("payload"), { mode: initial });
    const result = await runMetadata("chmod", ["--", mode, "file"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, "/work/file")).mode! & 0o7777, expected);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "payload");
  });
}

test("chmod GNU directory setid preservation and explicit clearing", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const [mode, expected] of [["755", 0o6755], ["0755", 0o6755], ["00755", 0o755], ["=755", 0o755], ["u=rwx,go=rx", 0o6755], ["a-s", 0o755]] as const) {
    await setattrFusePath(fs, "/work", {mode:0o6755});
    const result = await runMetadata("chmod", [mode, "/work"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, "/work")).mode! & 0o7777, expected, mode);
  }
});

test("chmod recursive changes skip descendant symlinks and follow command-line links", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/tree/sub", { recursive: true });
  await writeFuseFile(fs, "/work/tree/sub/file", new Uint8Array(), { mode: 0o600 });
  await writeFuseFile(fs, "/work/outside", new Uint8Array(), { mode: 0o600 });
  await symlinkFusePath(fs, "../outside", "/work/tree/link");
  await symlinkFusePath(fs, "tree", "/work/start");
  assert.equal((await runMetadata("chmod", ["-R", "a+rX", "start"], fs)).exitCode, 0);
  assert.equal((await statFusePath(fs, "/work/tree/sub/file")).mode! & 0o777, 0o644);
  assert.equal((await statFusePath(fs, "/work/outside")).mode! & 0o777, 0o600);
  assert.equal((await statFusePath(fs, "/work/tree/link", {followFinal:false})).type, "symlink");
});

test("chmod reference, quiet errors, literal paths and invalid modes", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/reference", new Uint8Array(), { mode: 0o751 });
  await writeFuseFile(fs, "/work/a b;$x", new Uint8Array(), { mode: 0o600 });
  assert.equal((await runMetadata("chmod", ["--reference=reference", "a b;$x"], fs)).exitCode, 0);
  assert.equal((await statFusePath(fs, "/work/a b;$x")).mode! & 0o777, 0o751);
  for (const mode of ["888", "u+q", "u=ug", "", "a+r,", "10000"]) {
    assert.equal((await runMetadata("chmod", [mode, "a b;$x"], fs)).exitCode, 1, mode);
    assert.equal((await statFusePath(fs, "/work/a b;$x")).mode! & 0o777, 0o751);
  }
  const quiet = await runMetadata("chmod", ["-f", "600", "missing"], fs);
  assert.equal(quiet.exitCode, 1);
  assert.equal(quiet.stderr, "");
  assert.equal((await runMetadata("chmod", ["-R", "777", "/"], fs)).exitCode, 1);
});

test("chmod capabilities, cancellation and traversal quotas remain explicit", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/tree", { recursive: true });
  await writeFuseFile(fs, "/work/tree/file", Uint8Array.of(7));
  const unsupported = new Proxy(fs, { get(target, property) { return property === "setattr" ? undefined : Reflect.get(target, property); } });
  const denied = await runMetadata("chmod", ["777", "tree"], unsupported);
  assert.equal(denied.exitCode, 1);
  assert.match(denied.stderr, /ENOTSUP/u);
  const limited = await runMetadata("chmod", ["-R", "a+rX", "tree"], fs, { limits: { maxEntries: 1 } });
  assert.equal(limited.exitCode, 1);
  assert.match(limited.stderr, /limit/u);
  const controller = new AbortController();
  const reason = new Error("stop chmod");
  controller.abort(reason);
  await assert.rejects(runMetadata("chmod", ["777", "tree/file"], fs, {}, controller.signal), error => error === reason);
  assert.deepEqual(await readFuseFile(fs, "/work/tree/file"), Uint8Array.of(7));
});

test("chmod -r removes read permissions from the reported two-file fixture", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/first", new Uint8Array(), { mode: 0o755 });
  await writeFuseFile(fs, "/work/second", new Uint8Array(), { mode: 0o644 });
  const result = await runMetadata("chmod", ["-r", "first", "second"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/first")).mode! & 0o777, 0o311);
  assert.equal((await statFusePath(fs, "/work/second")).mode! & 0o777, 0o200);
  const numeric = await runMetadata("chmod", ["-0777", "first", "second"], fs);
  assert.equal(numeric.exitCode, 0, numeric.stderr);
  assert.equal((await statFusePath(fs, "/work/first")).mode! & 0o777, 0);
  assert.equal((await statFusePath(fs, "/work/second")).mode! & 0o777, 0);
});
