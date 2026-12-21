import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createProjectedFuseFileSystem, type FuseDescriptorSource } from "../src/fs/devices/fuse.js";
import { getFuseRuntimeIdentity, mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, resolveFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "../src/runtime-core.js";
import { FsError } from "../src/contracts/errors.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
function file(): FuseDescriptorSource {
  const attr = { type: "file" as const, mode: 0o555, size: 0n };
  return { identity: {}, async getattr() { return attr; }, async access(mask) { if (mask & 2) throw new FsError("EROFS"); },
    async open(options) {
      if (options?.access && options.access !== "read") throw new FsError("EROFS");
      return { async getattr() { return attr; }, async read() { return new Uint8Array(); }, async release() {} };
    } };
}
function project(backing: FuseFileSystem, files: Map<string, FuseDescriptorSource>) {
  return createProjectedFuseFileSystem(backing, ["/bin", "/usr/bin"].map(path => ({ path, get: name => files.get(name), names: () => files.keys() })));
}

test("projections retain live names and borrowed filesystem ownership without startup I/O", async () => {
  const memory = createMemoryFuseFileSystem();
  let lookups = 0, stats = 0;
  const backing = { ...memory, pathLimits: { maxPathBytes: 512, maxPathComponents: 32 },
    async lookup(...args: Parameters<typeof memory.lookup>) { lookups++; return memory.lookup(...args); },
    async getattr(...args: Parameters<typeof memory.getattr>) { stats++; return memory.getattr(...args); } };
  const files = new Map([["tool", file()]]);
  const fs = project(backing, files);
  assert.equal(lookups, 0);
  assert.equal(stats, 0);
  assert.equal(getFuseRuntimeIdentity(fs), getFuseRuntimeIdentity(backing));
  assert.equal(fs.pathLimits, backing.pathLimits);
  for (const path of ["/bin", "/usr/bin"]) {
    assert.deepEqual((await readFuseDirectory(fs, path)).map(entry => text(entry.name)), ["tool"]);
    assert.equal((await statFusePath(fs, `${path}/tool`)).mode, 0o555);
  }
  files.delete("tool");
  files.set("added", file());
  await assert.rejects(statFusePath(fs, "/bin/tool"), { code: "ENOENT" });
  assert.deepEqual((await readFuseDirectory(fs, "/usr/bin")).map(entry => text(entry.name)), ["added"]);
  await fs.destroy();
  await assert.rejects(fs.getattr(fs.root), { code: "EBADF" });
  assert.deepEqual(await readFuseDirectory(memory, "/"), []);
  await memory.destroy();
});

test("projections preserve supplied symlink namespaces and byte names", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/opt/bin", { recursive: true });
  await symlinkFusePath(backing, "/opt", "/usr");
  await writeFuseFile(backing, "/opt/keep", bytes("keep"));
  await writeFuseFile(backing, "/script", bytes("script"));
  await symlinkFusePath(backing, "/script", "/opt/bin/absolute");
  await symlinkFusePath(backing, "../../script", "/opt/bin/relative");
  await writeFuseFile(backing, "/raw", new Uint8Array());
  const fs = project({ ...backing, lookup(parent, name, options) {
    return backing.lookup(parent, name.length === 1 && name[0] === 255 ? bytes("raw") : name, options);
  } }, new Map([["tool", file()]]));
  try {
    assert.equal(text(await readFuseFile(fs, "/usr/keep")), "keep");
    assert.equal(text(await readFuseFile(fs, "/usr/bin/absolute")), "script");
    assert.equal(text(await readFuseFile(fs, "/usr/bin/relative")), "script");
    assert.deepEqual((await readFuseDirectory(fs, "/usr/bin")).map(entry => text(entry.name)).sort(), ["absolute", "relative", "tool"]);
    const entry = await fs.lookup(fs.root, Uint8Array.of(255));
    await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); await backing.destroy(); }
});

test("synthetic entries resist mutations while supplied files keep their authority", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/bin");
  await writeFuseFile(backing, "/bin/tool", bytes("hidden"));
  const fs = project(backing, new Map([["tool", file()]]));
  try {
    assert.deepEqual(await readFuseFile(fs, "/bin/tool"), new Uint8Array());
    await assert.rejects(writeFuseFile(fs, "/bin/tool", bytes("changed")));
    await assert.rejects(removeFusePath(fs, "/bin/tool"));
    await assert.rejects(setattrFusePath(fs, "/bin/tool", { mode: 0o777 }));
    await assert.rejects(removeFusePath(fs, "/bin", { recursive: true }));
    assert.equal(text(await readFuseFile(backing, "/bin/tool")), "hidden");
    await writeFuseFile(fs, "/bin/custom", bytes("custom"));
    assert.equal(text(await readFuseFile(backing, "/bin/custom")), "custom");
  } finally { await fs.destroy(); await backing.destroy(); }
});

test("projected directory pages are bounded and enumerate names once per handle", async () => {
  const backing = createMemoryFuseFileSystem();
  const files = new Map([["first", file()], ["second", file()]]);
  let enumerations = 0;
  const fs = createProjectedFuseFileSystem(backing, [{ path: "/bin", get: name => files.get(name), names() { enumerations++; return files.keys(); } }]);
  const entry = await resolveFusePath(fs, "/bin");
  const dh = await fs.opendir(entry.ino);
  try {
    assert.deepEqual(await fs.readdir(entry.ino, dh, 0n, 0), { entries: [], eof: false });
    const first = await fs.readdir(entry.ino, dh, 0n, 1);
    const second = await fs.readdir(entry.ino, dh, first.entries[0]!.nextOffset, 1);
    assert.deepEqual([...first.entries, ...second.entries].map(entry => text(entry.name)), ["first", "second"]);
    assert.equal(enumerations, 1);
  } finally { await fs.releasedir(entry.ino, dh); await entry.forget(); await fs.destroy(); await backing.destroy(); }
});

test("nested projection directories take precedence over duplicate generated names", async () => {
  const backing = createMemoryFuseFileSystem();
  const source = file();
  const fs = createProjectedFuseFileSystem(backing, [
    { path: "/a", get: () => source, names: () => ["nested", "nested"] },
    { path: "/a/nested", get: () => undefined, names: () => [] },
  ]);
  try {
    const entries = await readFuseDirectory(fs, "/a");
    assert.deepEqual(entries.map(entry => [text(entry.name), entry.type]), [["nested", "directory"]]);
    assert.equal((await statFusePath(fs, "/a/nested")).mode, 0o40555);
  } finally { await fs.destroy(); await backing.destroy(); }
});

test("projection revisions combine backing and live entry changes", async () => {
  const backing = createMemoryFuseFileSystem();
  let projectionRevision: object | undefined = {};
  const fs = createProjectedFuseFileSystem(backing, [], () => projectionRevision);
  try {
    const initial = fs.metadataRevision;
    assert.ok(initial);
    assert.equal(fs.metadataRevision, initial);
    await writeFuseFile(backing, "/changed", bytes("changed"));
    const changedBacking = fs.metadataRevision;
    assert.ok(changedBacking);
    assert.notEqual(changedBacking, initial);
    projectionRevision = {};
    const changedProjection = fs.metadataRevision;
    assert.ok(changedProjection);
    assert.notEqual(changedProjection, changedBacking);
    assert.equal(fs.metadataRevision, changedProjection);
    projectionRevision = undefined;
    assert.equal(fs.metadataRevision, undefined);
  } finally { await fs.destroy(); await backing.destroy(); }
});

test("untracked backing filesystems do not query projection revisions", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = createProjectedFuseFileSystem({ ...backing, metadataRevision: undefined }, [], () => assert.fail("untracked backing cannot certify metadata"));
  try { assert.equal(fs.metadataRevision, undefined); }
  finally { await fs.destroy(); await backing.destroy(); }
});
