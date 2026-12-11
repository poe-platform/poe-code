import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { FsError, toByteSource, type CommandContext } from "../../src/contracts/index.js";
import { MoveBudget, moveAcrossDevices } from "../../src/commands/move.js";

function context(fs: CommandContext["fs"]): CommandContext {
  return { command: "mv", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
}

test("cross-device recursive move rejects unsupported atomic publication before destination effects", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/source/sub", { recursive: true });
  await writeFuseFile(backing, "/source/sub/file", Uint8Array.of(1, 2));
  await mkdirFusePath(backing, "/destination");
  const core = backing;
  let mutations = 0;
  const fs = { ...core,
    async lookup(...args: Parameters<typeof core.lookup>) {
      const entry = await core.lookup(...args);
      return { ...entry, attr: { ...entry.attr, atomicPublication: false } };
    },
    async getattr(...args: Parameters<typeof core.getattr>) {
      const attr = await core.getattr(...args);
      return { ...attr, atomicPublication: false };
    },
    async mkdir(...args: Parameters<NonNullable<typeof core.mkdir>>) { mutations++; return core.mkdir!(...args); },
    async publish() { mutations++; throw new FsError("ENOTSUP"); },
    async unlink(...args: Parameters<NonNullable<typeof core.unlink>>) {
      mutations++;
      return core.unlink!(...args);
    },
  };
  const command = context(fs);
  await assert.rejects(moveAcrossDevices(command, "/source", "/destination/new", false, new MoveBudget(command.signal)), { code: "ENOTSUP" });
  assert.deepEqual(await readFuseDirectory(backing, "/destination"), []);
  assert.deepEqual(await readFuseFile(backing, "/source/sub/file"), Uint8Array.of(1, 2));
  assert.equal(mutations, 0);
  await core.destroy();
});

test("cross-device symlink replacement keeps the destination when atomic publication fails", async () => {
  const backing = createMemoryFuseFileSystem();
  await symlinkFusePath(backing, "/new", "/source");
  await symlinkFusePath(backing, "/old", "/target");
  const core = backing;
  const failure = new FsError("EACCES");
  const command = context({ ...core, async publishSymlink() { throw failure; } });
  await assert.rejects(moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), error => error === failure);
  assert.equal(await readlinkFusePath(backing, "/source"), "/new");
  assert.equal(await readlinkFusePath(backing, "/target"), "/old");
  await core.destroy();
});

for (const treeRemoval of [false, undefined]) test(`cross-device file move uses guarded entry removal without recursive tree removal: ${treeRemoval}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/source", Uint8Array.of(1));
  const core = backing;
  const fs = { ...core, async getattr(...args: Parameters<typeof core.getattr>) {
    const attr = { ...await core.getattr(...args) };
    if (treeRemoval === undefined) delete attr.treeRemoval;
    else attr.treeRemoval = treeRemoval;
    return attr;
  } };
  delete fs.removeTree;
  const command = context(fs);
  assert.equal(await moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), true);
  assert.deepEqual(await readFuseFile(backing, "/target"), Uint8Array.of(1));
  await assert.rejects(statFusePath(backing, "/source", {followFinal:false}), { code: "ENOENT" });
  await core.destroy();
});

for (const existing of [true, false]) test(`cross-device symlink move publishes the link target atomically: existing=${existing}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await symlinkFusePath(backing, "../new", "/source");
  if (existing) await symlinkFusePath(backing, "/old", "/target");
  const command = context(backing);
  assert.equal(await moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), true);
  assert.equal(await readlinkFusePath(backing, "/target"), "../new");
  await assert.rejects(statFusePath(backing, "/source", {followFinal:false}), { code: "ENOENT" });
  await command.fs.destroy();
});

test("cross-device recursive symlink move refuses absent atomic publication before creating directories", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/source/sub", { recursive: true });
  await symlinkFusePath(backing, "/value", "/source/sub/link");
  const core = backing;
  const fs = { ...core };
  delete fs.publishSymlink;
  const command = context(fs);
  await assert.rejects(moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), { code: "ENOTSUP" });
  assert.equal(await readlinkFusePath(backing, "/source/sub/link"), "/value");
  await assert.rejects(statFusePath(backing, "/target", {followFinal:false}), { code: "ENOENT" });
  await core.destroy();
});

test("cross-device recursive move refuses non-UTF8 child names before destination effects", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/source");
  await writeFuseFile(backing, "/source/file", Uint8Array.of(1));
  const core = backing;
  const command = context({ ...core, async readdir(...args: Parameters<typeof core.readdir>) {
    const page = await core.readdir(...args);
    return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Uint8Array.of(255) })) };
  } });
  await assert.rejects(moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), { code: "ENOTSUP" });
  await assert.rejects(statFusePath(backing, "/target", {followFinal:false}), { code: "ENOENT" });
  assert.deepEqual(await readFuseFile(backing, "/source/file"), Uint8Array.of(1));
  await core.destroy();
});

test("cross-device recursive move preserves a BOM-prefixed child name", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/source");
  await writeFuseFile(backing, "/source/\ufefffile", Uint8Array.of(1));
  const command = context(backing);
  assert.equal(await moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), true);
  assert.deepEqual(await readFuseFile(backing, "/target/\ufefffile"), Uint8Array.of(1));
  await assert.rejects(statFusePath(backing, "/target/file", {followFinal:false}), { code: "ENOENT" });
  await command.fs.destroy();
});

for (const primaryFails of [true, false]) test(`cross-device move reader cleanup preserves primary failure: ${primaryFails}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/source", Uint8Array.of(1));
  const core = backing;
  const primary = new FsError("EACCES"), cleanup = new Error("release failed");
  let released = 0;
  const command = context({ ...core,
    async publish(...args: Parameters<NonNullable<typeof core.publish>>) {
      if (primaryFails) throw primary;
      return core.publish!(...args);
    },
    async release(...args: Parameters<typeof core.release>) { released++; await core.release(...args); throw cleanup; },
  });
  await assert.rejects(moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)),
    error => error === (primaryFails ? primary : cleanup));
  assert.equal(released, 1);
  assert.deepEqual(await readFuseFile(backing, "/source"), Uint8Array.of(1));
  await core.destroy();
});

test("cross-device move publishes atomically and retains the old destination handle", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/source", Uint8Array.of(1, 2));
  await writeFuseFile(backing, "/target", Uint8Array.of(9));
  const fs = backing;
  const prior = await fs.lookup(fs.root, new TextEncoder().encode("target"));
  const handle = await fs.open(prior.ino, { access: "read" });
  const command = context(fs);
  assert.equal(await moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), true);
  assert.deepEqual(await readFuseFile(backing, "/target"), Uint8Array.of(1, 2));
  assert.deepEqual(await fs.read(prior.ino, handle, 0n, 10), Uint8Array.of(9));
  await assert.rejects(statFusePath(backing, "/source"), { code: "ENOENT" });
  await fs.release(prior.ino, handle);
  await fs.forget(prior.ino, 1);
  await fs.destroy();
});

test("cross-device recursive move removes source aliases using atomic unlink receipts", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/source/sub", { recursive: true });
  await writeFuseFile(backing, "/source/one", Uint8Array.of(1, 2));
  await linkFusePath(backing, "/source/one", "/source/sub/two");
  const command = context(backing);
  assert.equal(await moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), true);
  assert.deepEqual(await readFuseFile(backing, "/target/one"), Uint8Array.of(1, 2));
  assert.deepEqual(await readFuseFile(backing, "/target/sub/two"), Uint8Array.of(1, 2));
  await assert.rejects(statFusePath(backing, "/source"), { code: "ENOENT" });
  await command.fs.destroy();
});

test("cross-device move preserves a concurrently changed source alias", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/source");
  await writeFuseFile(backing, "/source/one", Uint8Array.of(1));
  await linkFusePath(backing, "/source/one", "/source/two");
  const core = backing;
  let removed = false;
  const fs = { ...core, async unlink(...args: Parameters<NonNullable<typeof core.unlink>>) {
    const result = await core.unlink!(...args);
    if (!removed) {
      removed = true;
      const remaining = new TextDecoder().decode(args[1]) === "one" ? "/source/two" : "/source/one";
      await writeFuseFile(backing, remaining, Uint8Array.of(7));
    }
    return result;
  } };
  const command = context(fs);
  await assert.rejects(moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), { code: "EAGAIN" });
  const remaining = await readFuseDirectory(backing, "/source");
  assert.equal(remaining.length, 1);
  assert.deepEqual(await readFuseFile(backing, `/source/${Buffer.from(remaining[0]!.name).toString()}`), Uint8Array.of(7));
  await core.destroy();
});

for (const race of ["source", "destination"] as const) test(`cross-device move rejects ${race} changes during publication without deleting source`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/source", Uint8Array.of(1));
  await writeFuseFile(backing, "/target", Uint8Array.of(9));
  const core = backing;
  const fs = { ...core, async publish(...args: Parameters<NonNullable<typeof core.publish>>) {
    await writeFuseFile(backing, race === "source" ? "/source" : "/target", Uint8Array.of(8));
    return core.publish!(...args);
  } };
  const command = context(fs);
  await assert.rejects(moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)),
    error => error instanceof Error && ["EBUSY", "EAGAIN"].includes((error as { code?: string }).code ?? ""));
  assert.deepEqual(await readFuseFile(backing, "/source"), Uint8Array.of(race === "source" ? 8 : 1));
  assert.deepEqual(await readFuseFile(backing, "/target"), Uint8Array.of(race === "source" ? 9 : 8));
  await core.destroy();
});

test("cross-device move releases the retained reader after falsey cancellation", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/source", Uint8Array.of(1));
  await writeFuseFile(backing, "/target", Uint8Array.of(9));
  const core = backing;
  const controller = new AbortController();
  let opened = 0, released = 0;
  const fs = { ...core,
    async open(...args: Parameters<typeof core.open>) { opened++; return core.open(...args); },
    async read(...args: Parameters<typeof core.read>) {
      const bytes = await core.read(...args);
      controller.abort(false);
      return bytes;
    },
    async release(...args: Parameters<typeof core.release>) { released++; await core.release(...args); },
  };
  const command = { ...context(fs), signal: controller.signal };
  await assert.rejects(moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), reason => reason === false);
  assert.equal(opened, 1);
  assert.equal(released, 1);
  assert.deepEqual(await readFuseFile(backing, "/source"), Uint8Array.of(1));
  assert.deepEqual(await readFuseFile(backing, "/target"), Uint8Array.of(9));
  await core.destroy();
});
