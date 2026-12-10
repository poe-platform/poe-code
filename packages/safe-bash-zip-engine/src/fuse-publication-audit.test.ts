import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, linkFusePath, mkdirFusePath, readFuseFile, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext, type FuseEntry } from "safe-bash-contracts";
import { DEFAULT_ARCHIVE_LIMITS, type Budget } from "safe-bash-io-engine/commands/archive/internal";
import { publishZip, ZipScope } from "./zip/safety.js";
import { publishZipVolumes } from "./zip/volumes.js";
import { inspectZipMoveSource, removeZipSources } from "./zip/move.js";

function context(fs: CommandContext["fs"], signal = new AbortController().signal): CommandContext {
  return { fs, command: "zip", args: [], env: {}, cwd: "/", signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} } };
}

test("ZIP rejects unsupported hardlink preservation before staging or publication", async () => {
  const core = createMemoryFuseFileSystem();
  await writeFuseFile(core, "/a.zip", Uint8Array.of(9));
  await linkFusePath(core, "/a.zip", "/alias.zip");
  let reads = 0, staged = 0, published = 0;
  const fs = { ...core,
    async createAnonymous(...args: Parameters<NonNullable<typeof core.createAnonymous>>) { staged++; return core.createAnonymous!(...args); },
    async publish(...args: Parameters<NonNullable<typeof core.publish>>) { published++; return core.publish!(...args); },
  };
  const scope = new ZipScope(context(fs), DEFAULT_ARCHIVE_LIMITS);
  try {
    const parent = (await scope.stat("/"))!;
    const existing = (await scope.stat("/a.zip"))!;
    await assert.rejects(publishZip(scope, { output: "/a.zip", parent: "/", parentName: "/", parentStat: { ...parent, attr: { ...parent.attr, preserveIdentityPublication: false } },
      existing: { ...existing, attr: { ...existing.attr, preserveIdentityPublication: false } },
      source: { async *[Symbol.asyncIterator]() { reads++; yield Uint8Array.of(1); } }, validate: async () => {},
    }), /identity|hardlink/);
    assert.deepEqual({ reads, staged, published }, { reads: 0, staged: 0, published: 0 });
    assert.deepEqual(await readFuseFile(core, "/alias.zip"), Uint8Array.of(9));
  } finally { await scope.close(); await core.destroy(); }
});

for (const split of [false, true]) test(`ZIP publication rejects parent replacement during commit, split=${split}`, async () => {
  const core = createMemoryFuseFileSystem();
  await mkdirFusePath(core, "/output");
  await writeFuseFile(core, "/output/a.zip", Uint8Array.of(9));
  const replaceParent = async () => {
    await renameFusePath(core, "/output", "/held");
    await mkdirFusePath(core, "/output");
    await writeFuseFile(core, "/output/a.zip", Uint8Array.of(8));
  };
  const fs = { ...core,
    async publish(...args: Parameters<NonNullable<typeof core.publish>>) { await replaceParent(); return core.publish!(...args); },
    async publishBatch(...args: Parameters<NonNullable<typeof core.publishBatch>>) { await replaceParent(); return core.publishBatch!(...args); },
  };
  const scope = new ZipScope(context(fs), DEFAULT_ARCHIVE_LIMITS);
  try {
    const prepared = { output: "/output/a.zip", parent: "/output", parentName: "/output",
      parentStat: (await scope.stat("/output"))!, existing: await scope.stat("/output/a.zip"), bytes: Uint8Array.of(1) };
    await assert.rejects(split ? publishZipVolumes(scope, prepared, [Uint8Array.of(2), Uint8Array.of(1)], [], async () => {}) : publishZip(scope, prepared), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(core, "/held/a.zip"), Uint8Array.of(9));
    assert.deepEqual(await readFuseFile(core, "/output/a.zip"), Uint8Array.of(8));
  } finally { await scope.close(); await core.destroy(); }
});

for (const split of [false, true]) test(`ZIP retires a publication acquired after cancellation, split=${split}`, async () => {
  const core = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("committed then cancelled");
  let published: FuseEntry[] = [];
  const forgotten = new Map<FuseEntry["ino"], number>();
  const fs = { ...core,
    async publish(...args: Parameters<NonNullable<typeof core.publish>>) {
      const entry = await core.publish!(...args); published = [entry]; controller.abort(reason); return entry;
    },
    async publishBatch(...args: Parameters<NonNullable<typeof core.publishBatch>>) {
      published = await core.publishBatch!(...args); controller.abort(reason); return published;
    },
    async forget(...args: Parameters<typeof core.forget>) {
      if (published.some(entry => entry.ino === args[0])) forgotten.set(args[0], (forgotten.get(args[0]) ?? 0) + args[1]);
      return core.forget(...args);
    },
  };
  const scope = new ZipScope(context(fs, controller.signal), DEFAULT_ARCHIVE_LIMITS);
  try {
    const prepared = { output: "/a.zip", parent: "/", parentName: "/", parentStat: (await scope.stat("/"))!, existing: undefined, bytes: Uint8Array.of(1) };
    await assert.rejects(split ? publishZipVolumes(scope, prepared, [Uint8Array.of(2), Uint8Array.of(1)], [], async () => {}) : publishZip(scope, prepared), error => error === reason);
    assert.equal(published.length, split ? 2 : 1);
    assert.deepEqual(forgotten, new Map(published.map(entry => [entry.ino, 1])));
    assert.deepEqual(await readFuseFile(core, "/a.zip"), Uint8Array.of(1));
  } finally { await scope.close(); await core.destroy(); }
});

test("ZIP move removal refuses a parent swapped after its last observation", async () => {
  const core = createMemoryFuseFileSystem();
  await mkdirFusePath(core, "/input"); await writeFuseFile(core, "/input/a", Uint8Array.of(1));
  const fs = { ...core, async unlink(...args: Parameters<NonNullable<typeof core.unlink>>) {
    await renameFusePath(core, "/input", "/held"); await mkdirFusePath(core, "/input"); await writeFuseFile(core, "/input/a", Uint8Array.of(8));
    return core.unlink!(...args);
  } };
  const scope = new ZipScope(context(fs), DEFAULT_ARCHIVE_LIMITS);
  let warning = "";
  try {
    const source = await inspectZipMoveSource(scope, "/input/a", "a");
    await removeZipSources(scope, [source], { async output(text: string) { warning += text; } } as Budget, false);
    assert.match(warning, /error deleting a/);
    assert.deepEqual(await readFuseFile(core, "/held/a"), Uint8Array.of(1));
    assert.deepEqual(await readFuseFile(core, "/input/a"), Uint8Array.of(8));
  } finally { await scope.close(); await core.destroy(); }
});

test("ZIP split publication preserves every destination when a later volume appears during staging", async () => {
  const fs = createMemoryFuseFileSystem();
  const scope = new ZipScope(context(fs), DEFAULT_ARCHIVE_LIMITS);
  try {
    await writeFuseFile(fs, "/work.zip", Uint8Array.of(7));
    const prepared = { output: "/work.zip", parent: "/", parentName: "/",
      parentStat: (await scope.stat("/"))!, existing: await scope.stat("/work.zip") };
    const parts = [Uint8Array.of(1), Uint8Array.of(2), Uint8Array.of(3)];
    await assert.rejects(publishZipVolumes(scope, prepared, parts, [], async (_path, disk) => {
      if (disk === 2) await writeFuseFile(fs, "/work.z02", Uint8Array.of(99));
    }), { code: "EEXIST" });
    await assert.rejects(statFusePath(fs, "/work.z01"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/work.z02"), Uint8Array.of(99));
    assert.deepEqual(await readFuseFile(fs, "/work.zip"), Uint8Array.of(7));
  } finally { await scope.close(); await fs.destroy(); }
});

test("ZIP needs batch publication only when an archive spans multiple destinations", async () => {
  const core = createMemoryFuseFileSystem();
  const fs = { ...core };
  delete fs.publishBatch;
  const scope = new ZipScope(context(fs), DEFAULT_ARCHIVE_LIMITS);
  try {
    const prepared = { output: "/a.zip", parent: "/", parentName: "/",
      parentStat: (await scope.stat("/"))!, existing: undefined };
    const part = Uint8Array.of(1);
    await assert.rejects(publishZipVolumes(scope, prepared, [part, part], [], async () => {
      assert.fail("must refuse multiple destinations before staging");
    }), /atomic volume publication/);
    await assert.rejects(statFusePath(core, "/a.z01"), { code: "ENOENT" });
    await assert.rejects(statFusePath(core, "/a.zip"), { code: "ENOENT" });
    await publishZipVolumes(scope, prepared, [part], [], async () => {});
    assert.deepEqual(await readFuseFile(core, "/a.zip"), part);
  } finally { await scope.close(); await core.destroy(); }
});
