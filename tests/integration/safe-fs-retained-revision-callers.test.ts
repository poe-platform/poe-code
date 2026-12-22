import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem, type FuseFileSystem, type FuseRevision, type FuseStat, type FuseCreatedEntry } from "@poe-code/safe-fs/core";
import { FsError, mkdirFusePath, readFuseDirectory, readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createReplayFile } from "../../packages/safe-bash-command-csvkit/src/table/storage.js";
import { fileSource, retainedFileSource } from "../../packages/safe-bash-command-llm/src/file-source.js";
import { createLlmSpool } from "../../packages/safe-bash-command-llm/src/retained-spool.js";
import { createReplay } from "../../packages/safe-bash-network-engine/src/replay.js";
import { createArchiveScratchFactory } from "../../packages/safe-bash-io-engine/src/commands/archive/scratch.js";
import { DEFAULT_ARCHIVE_LIMITS } from "../../packages/safe-bash-io-engine/src/commands/archive/internal.js";
import { readPythonPackageFile, openPythonPackageFile } from "../../packages/safe-bash-command-python/src/package-file.js";
import { stagePythonPackage } from "../../packages/safe-bash-command-python/src/package-download.js";
import { createPythonSourceSnapshot } from "../../packages/safe-bash-command-python/src/source-snapshot.js";
import { createPythonPackageFileManifestStore } from "../../packages/safe-bash-command-python/src/manifest-file.js";

// This transport owns its receipts. The real backend decides whether an admitted
// generation still matches; allocating another receipt never means mutation.
function backend(revisions = true) {
  const core = createMemoryFuseFileSystem();
  const receipts = new WeakMap<FuseRevision, FuseRevision>();
  let anonymous: FuseCreatedEntry | undefined, checks = 0;
  let afterRead: (() => Promise<void>) | undefined;
  const stat = (value: FuseStat): FuseStat => {
    if (!value.revision) return value;
    if (!revisions) { const {revision, ...metadata} = value; void revision; return metadata; }
    const revision = Object.freeze({}) as FuseRevision;
    receipts.set(revision, value.revision);
    return { ...value, revision };
  };
  const receipt = (value: FuseRevision | null | undefined) => value == null ? value : receipts.get(value) ?? value;
  const fs: FuseFileSystem = { ...core,
    async lookup(...args) { const entry = await core.lookup(...args); return { ...entry, attr: stat(entry.attr) }; },
    async getattr(ino, fh, options = {}) {
      if (options.expected !== undefined) checks++;
      return stat(await core.getattr(ino, fh, { ...options, ...(options.expected === undefined ? {} : { expected: receipt(options.expected)! }) }));
    },
    async publish(parent, name, source, options) {
      const entry = await core.publish!(parent, name, source, { ...options, expected: receipt(options.expected)! });
      return { ...entry, attr: stat(entry.attr) };
    },
    async createAnonymous(...args) { return anonymous = await core.createAnonymous!(...args); },
    async read(...args) { const bytes = await core.read(...args); const change = afterRead; afterRead = undefined; await change?.(); return bytes; },
  };
  return { core, fs, get anonymous() { assert.ok(anonymous); return anonymous; }, get checks() { return checks; },
    afterRead(change: () => Promise<void>) { afterRead = change; },
    async mutate() { assert.ok(anonymous); await core.write!(anonymous.ino, anonymous.fh, 0n, Uint8Array.of(99)); },
  };
}
const signal = () => new AbortController().signal;
const context = (fs: FuseFileSystem): CommandContext => ({ fs, cwd: "/", env: {}, signal: signal(), command: "python", args: [], stdin: toByteSource(new Uint8Array()), stdout: { async write() {} }, stderr: { async write() {} } });
async function collect(source: AsyncIterable<Uint8Array>) { const chunks = []; for await (const bytes of source) chunks.push(bytes); return Buffer.concat(chunks); }

for (const change of ["none", "before", "after"] as const) {
  test(`CSV anonymous replay validates backend receipts: ${change}`, async () => {
    const b = backend(), file = await createReplayFile(b.fs, "/", signal(), () => {});
    try {
      await file.write(new Uint8Array(70000).fill(42)); await file.seal();
      if (change === "before") await b.mutate();
      if (change === "after") b.afterRead(b.mutate);
      if (change === "none") assert.deepEqual(await collect(file.read()), Buffer.alloc(70000, 42));
      else await assert.rejects(collect(file.read()), /replay storage changed/);
      assert.ok(b.checks > 0);
      assert.equal(b.anonymous.attr.nlink, 0n);
    } finally { await file.close(); await b.core.destroy(); }
  });
  test(`LLM anonymous replay and leases validate backend receipts: ${change}`, async () => {
    const b = backend(), spool = await createLlmSpool(b.fs, "/", signal());
    try {
      await spool.write(Uint8Array.of(42, 42));
      assert.deepEqual(await collect(spool.replay()), Buffer.from([42, 42]));
      if (change === "before") await b.mutate();
      if (change === "after") b.afterRead(b.mutate);
      if (change === "none") { const lease = await spool.lease(); try { assert.deepEqual(await collect(lease.bytes), Buffer.from([42, 42])); } finally { await lease.dispose(); } }
      else await assert.rejects(collect(spool.replay()), /LLM spool changed/);
      assert.ok(b.checks > 0);
    } finally { await spool.close(); await b.core.destroy(); }
  });
  test(`network anonymous replay validates backend receipts: ${change}`, async () => {
    const b = backend(), replay = await createReplay(b.fs, "/", signal());
    try {
      await replay.write(Uint8Array.of(42, 42));
      if (change === "before") await b.mutate();
      if (change === "after") b.afterRead(b.mutate);
      if (change === "none") assert.deepEqual(await collect(replay.read(signal())), Buffer.from([42, 42]));
      else await assert.rejects(collect(replay.read(signal())), /Upload replay storage changed/);
      assert.ok(b.checks > 0);
    } finally { await replay.close(); await b.core.destroy(); }
  });
  test(`archive anonymous scratch validates backend receipts: ${change}`, async () => {
    const b = backend(), factory = createArchiveScratchFactory({ context: context(b.fs), limits: { ...DEFAULT_ARCHIVE_LIMITS, maxBufferedFileBytes: 0 }, async operation(action) { return action(); } }, "/");
    try {
      const spool = await factory(); await spool.append(Uint8Array.of(42, 42)); const source = await spool.finish();
      if (change === "before") await b.mutate();
      if (change === "after") b.afterRead(b.mutate);
      if (change === "none") assert.deepEqual(await source.read(0, 2), Uint8Array.of(42, 42));
      else await assert.rejects(source.read(0, 2), /scratch changed after sealing/);
      assert.ok(b.checks > 0);
    } finally { await factory.close(); await b.core.destroy(); }
  });
}

test("LLM retained input stays readable after unlink and detects later handle mutation", async () => {
  const b = backend(); await writeFuseFile(b.core, "/input", Uint8Array.of(42, 42));
  const entry = await resolveFusePath(b.fs, "/input");
  const writer = await b.core.open(entry.ino, { access: "write" });
  await b.core.unlink!(b.core.root, new TextEncoder().encode("input"));
  const expected = await b.fs.getattr(entry.ino);
  try {
    const first = await retainedFileSource(b.fs, { ino: entry.ino, attr: expected }, signal());
    try { assert.deepEqual(await collect(first.bytes), Buffer.from([42, 42])); } finally { await first.dispose(); }
    const second = await retainedFileSource(b.fs, { ino: entry.ino, attr: expected }, signal());
    try { await b.core.write!(entry.ino, writer, 0n, Uint8Array.of(99)); await assert.rejects(collect(second.bytes), /attachment changed/); }
    finally { await second.dispose(); }
    assert.deepEqual(await readFuseDirectory(b.core, "/"), []);
  } finally { await b.core.release(entry.ino, writer); await entry.forget(); await b.core.destroy(); }
});

test("LLM acquisition preserves the original size-accounting receipt", async () => {
  const b = backend(); await writeFuseFile(b.core, "/input", Uint8Array.of(42, 42));
  try {
    const expectedStat = await statFusePath(b.fs, "/input");
    const source = await fileSource({ fs: b.fs, path: "/input", expectedStat, signal: signal() });
    try { assert.deepEqual(await collect(source.bytes), Buffer.from([42, 42])); } finally { await source.dispose(); }
    await writeFuseFile(b.core, "/input", Uint8Array.of(99, 99));
    await assert.rejects(fileSource({ fs: b.fs, path: "/input", expectedStat, signal: signal() }), /attachment changed/);
  } finally { await b.core.destroy(); }
});

for (const change of [false, true]) test(`Python staged artifact validates retained content: changed=${change}`, async () => {
  const b = backend();
  const artifact = await stagePythonPackage(context(b.fs), "/", toByteSource(Uint8Array.of(42, 42)), 10);
  try {
    assert.deepEqual(await artifact.read(0, 2), Uint8Array.of(42, 42));
    if (change) { b.afterRead(b.mutate); await assert.rejects(artifact.read(0, 2), /Canonical Python wheel changed/); }
    else assert.deepEqual(await artifact.read(0, 2), Uint8Array.of(42, 42));
    assert.ok(b.checks > 0);
  } finally { await artifact.close(); await b.core.destroy(); }
});

test("Python package admission preserves an earlier receipt and unlinked handle", async () => {
  const b = backend(); await writeFuseFile(b.core, "/wheel", Uint8Array.of(42, 42));
  const entry = await resolveFusePath(b.fs, "/wheel"), writer = await b.core.open(entry.ino, { access: "write" });
  try {
    const expected = await statFusePath(b.fs, "/wheel");
    const opened = await openPythonPackageFile(context(b.fs), "/wheel", 10, expected); await opened.close();
    await b.core.unlink!(b.core.root, new TextEncoder().encode("wheel"));
    const fh = await b.fs.open(entry.ino, { access: "read" });
    const artifact = await readPythonPackageFile(b.fs, { ino: entry.ino, fh, release: () => b.fs.release(entry.ino, fh) }, signal(), 10);
    try { assert.deepEqual(await artifact.read(0, 2), Uint8Array.of(42, 42)); await b.core.write!(entry.ino, writer, 0n, Uint8Array.of(99)); await assert.rejects(artifact.read(0, 2), /Canonical Python wheel changed/); }
    finally { await artifact.close(); }
  } finally { await b.core.release(entry.ino, writer); await entry.forget(); await b.core.destroy(); }
});

for (const change of [false, true]) test(`Python source copy validates its original content: changed=${change}`, async () => {
  const b = backend(); await mkdirFusePath(b.core, "/source"); await mkdirFusePath(b.core, "/build"); await writeFuseFile(b.core, "/source/file", Uint8Array.of(42, 42));
  try {
    if (change) b.afterRead(() => writeFuseFile(b.core, "/source/file", Uint8Array.of(99, 99)));
    const copied = createPythonSourceSnapshot("/source", "/build", context(b.fs));
    if (change) { await assert.rejects(copied, /Python source changed while copying/); assert.deepEqual(await readFuseDirectory(b.core, "/build"), []); }
    else { const snapshot = await copied; try { assert.deepEqual(await readFuseFile(b.core, snapshot.path + "/file"), Uint8Array.of(42, 42)); } finally { await snapshot.dispose(); } }
  } finally { await b.core.destroy(); }
});

test("manifest CAS tokens stay stable only while the backend validates the admitted generation", async () => {
  const b = backend(), options = { signal: signal() }, store = createPythonPackageFileManifestStore({ fs: b.fs, directory: "/manifests", filename: "manifest.json" });
  try {
    assert.equal(await store.compareAndSet("scope", undefined, Uint8Array.of(42, 42), options), true);
    const first = await store.get("scope", options); assert.ok(first);
    const again = await store.get("scope", options); assert.equal(again?.revision, first.revision);
    await writeFuseFile(b.core, "/manifests/manifest.json", Uint8Array.of(99, 99));
    const changed = await store.get("scope", options); assert.ok(changed); assert.notEqual(changed.revision, first.revision);
    assert.equal(await store.compareAndSet("scope", first.revision, Uint8Array.of(1), options), false);
    assert.equal(await store.compareAndSet("scope", changed.revision, Uint8Array.of(1), options), true);
    assert.ok(b.checks > 0);
  } finally { await b.core.destroy(); }
});

for (const change of [false, true]) test(`Python sequential package acquisition validates the admitted source: changed=${change}`, async () => {
  const b = backend(); await writeFuseFile(b.core, "/wheel", Uint8Array.of(42, 42));
  const fs: FuseFileSystem = { ...b.fs, async fileInfo(...args) { return { ...await b.core.fileInfo!(...args), seekable: false }; } };
  try {
    const expected = await statFusePath(fs, "/wheel");
    if (change) b.afterRead(() => writeFuseFile(b.core, "/wheel", Uint8Array.of(99, 99)));
    const opened = openPythonPackageFile(context(fs), "/wheel", 10, expected);
    if (change) await assert.rejects(opened, /Canonical Python wheel changed/);
    else { const artifact = await opened; try { assert.deepEqual(await artifact.read(0, 2), Uint8Array.of(42, 42)); } finally { await artifact.close(); } }
  } finally { await b.core.destroy(); }
});


test("CSV replay preserves receipt-less metadata validation", async () => {
  const b = backend(false), file = await createReplayFile(b.fs, "/", signal(), () => {});
  try { await file.write(new Uint8Array(70000).fill(42)); await file.seal(); assert.deepEqual(await collect(file.read()), Buffer.alloc(70000, 42)); assert.equal(b.checks, 0); }
  finally { await file.close(); await b.core.destroy(); }
});

test("network replay preserves receipt-less metadata validation", async () => {
  const b = backend(false), replay = await createReplay(b.fs, "/", signal());
  try { await replay.write(Uint8Array.of(42)); assert.deepEqual(await collect(replay.read(signal())), Buffer.from([42])); assert.equal(b.checks, 0); }
  finally { await replay.close(); await b.core.destroy(); }
});

test("archive scratch preserves receipt-less metadata validation", async () => {
  const b = backend(false), factory = createArchiveScratchFactory({ context: context(b.fs), limits: DEFAULT_ARCHIVE_LIMITS, async operation(action) { return action(); } }, "/");
  try { const spool = await factory(); await spool.append(Uint8Array.of(42)); const source = await spool.finish(); assert.deepEqual(await source.read(0, 1), Uint8Array.of(42)); assert.equal(b.checks, 0); }
  finally { await factory.close(); await b.core.destroy(); }
});

test("Python package reads preserve receipt-less metadata validation", async () => {
  const b = backend(false);
  try { const artifact = await stagePythonPackage(context(b.fs), "/", toByteSource(Uint8Array.of(42)), 10); try { assert.deepEqual(await artifact.read(0, 1), Uint8Array.of(42)); assert.equal(b.checks, 0); } finally { await artifact.close(); } }
  finally { await b.core.destroy(); }
});

test("Python source copies preserve receipt-less metadata validation", async () => {
  const b = backend(false); await mkdirFusePath(b.core, "/source"); await mkdirFusePath(b.core, "/build"); await writeFuseFile(b.core, "/source/file", Uint8Array.of(42));
  try { const snapshot = await createPythonSourceSnapshot("/source", "/build", context(b.fs)); try { assert.deepEqual(await readFuseFile(b.core, snapshot.path + "/file"), Uint8Array.of(42)); assert.equal(b.checks, 0); } finally { await snapshot.dispose(); } }
  finally { await b.core.destroy(); }
});

test("manifest receipt-less reads retain tokens while conditional updates require receipts", async () => {
  const b = backend(false), options = {signal: signal()}, store = createPythonPackageFileManifestStore({fs: b.fs, directory: "/manifests", filename: "manifest.json"});
  try { assert.equal(await store.compareAndSet("scope", undefined, Uint8Array.of(42), options), true); const first = await store.get("scope", options); assert.ok(first); assert.deepEqual(await store.get("scope", options), first); await assert.rejects(store.compareAndSet("scope", first.revision, Uint8Array.of(99), options), /conditional revision receipts/); assert.equal(b.checks, 0); }
  finally { await b.core.destroy(); }
});

test("LLM receipt-less attachments and spools retain their existing refusal", async () => {
  const b = backend(false); await writeFuseFile(b.core, "/input", Uint8Array.of(42));
  try { await assert.rejects(fileSource({fs: b.fs, path: "/input", signal: signal()}), {code: "ENOTSUP"}); const spool = await createLlmSpool(b.fs, "/", signal()); try { await spool.write(Uint8Array.of(42)); await assert.rejects(collect(spool.replay()), /LLM spool changed/); } finally { await spool.close(); } }
  finally { await b.core.destroy(); }
});


for (const consumer of ["attachment", "replay"] as const) test(`guarded cancellation preserves an EAGAIN abort reason: ${consumer}`, async () => {
  const b = backend(), controller = new AbortController(), reason = new FsError("EAGAIN");
  await writeFuseFile(b.core, "/input", Uint8Array.of(42));
  const fs: FuseFileSystem = {...b.fs, async getattr(ino, fh, options) { if (options?.expected !== undefined) controller.abort(reason); return b.fs.getattr(ino, fh, options); }};
  try {
    if (consumer === "attachment") await assert.rejects(fileSource({fs, path: "/input", signal: controller.signal}), error => error === reason);
    else {
      const replay = await createReplay(fs, "/", controller.signal);
      try { await replay.write(Uint8Array.of(42)); await assert.rejects(collect(replay.read(signal())), error => error === reason); }
      finally { await replay.close(); }
    }
  } finally { await b.core.destroy(); }
});
