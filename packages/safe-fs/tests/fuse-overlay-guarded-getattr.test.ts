import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import type { FuseEntry, FuseFileSystem, FuseInode, FuseRevision, FuseStat } from "../src/contracts/fuse.js";
import { FsError } from "../src/contracts/errors.js";
import { fuseAtomicInspections } from "../src/fs/fuse-atomic.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const content = () => (async function* () { yield bytes("replacement"); })();

function freshReceipts(fs: FuseFileSystem) {
  const receipts = new WeakMap<FuseRevision, FuseRevision>();
  const hooks: { afterGetattr?: (ino: FuseInode, expected: FuseRevision | undefined) => Promise<void> } = {};
  const describe = (attr: FuseStat): FuseStat => {
    if (attr.revision === undefined) return attr;
    const revision = {} as FuseRevision;
    receipts.set(revision, attr.revision);
    return { ...attr, revision };
  };
  const describeEntry = <T extends FuseEntry>(entry: T): T => ({ ...entry, attr: describe(entry.attr) });
  const controls = <T extends { readonly expected?: FuseRevision | null }>(options: T): T => {
    if (options.expected === undefined || options.expected === null) return options;
    const expected = receipts.get(options.expected);
    if (!expected) throw new FsError("EAGAIN");
    return { ...options, expected };
  };
  const wrapped: FuseFileSystem = { ...fs,
    async lookup(...args) { return describeEntry(await fs.lookup(...args)); },
    async getattr(ino, fh, options = {}) {
      const stat = await fs.getattr(ino, fh, controls(options));
      await hooks.afterGetattr?.(ino, options.expected);
      return describe(stat);
    },
    async create(parent, name, options) { return describeEntry(await fs.create!(parent, name, controls(options))); },
    async mkdir(parent, name, mode, options = {}) { return describeEntry(await fs.mkdir!(parent, name, mode, controls(options))); },
    async link(ino, parent, name, options = {}) { return describeEntry(await fs.link!(ino, parent, name, controls(options))); },
    async setattr(ino, changes, fh, options = {}) { return describe(await fs.setattr!(ino, changes, fh, controls(options))); },
    async publish(parent, name, source, options) {
      return describeEntry(await fs.publish!(parent, name, source, { ...controls(options),
        ...(options.backup ? { backup: controls(options.backup) } : {}) }));
    },
    async publishBatch(files, options) { return (await fs.publishBatch!(files.map(controls), options)).map(describeEntry); },
    async unlink(parent, name, options = {}) {
      const removed = await fs.unlink!(parent, name, controls(options));
      if (removed) return { entry: describe(removed.entry), parent: describe(removed.parent) };
    },
    async rmdir(parent, name, options = {}) {
      const removed = await fs.rmdir!(parent, name, controls(options));
      if (removed) return { entry: describe(removed.entry), parent: describe(removed.parent) };
    },
  };
  fuseAtomicInspections.set(wrapped, fuseAtomicInspections.get(fs)!);
  return { fs: wrapped, hooks };
}

function fixture() {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const high = freshReceipts(upper), low = freshReceipts(lower);
  const fs = createOverlayFuseFileSystem({ upper: high.fs, lower: low.fs });
  onTestFinished(async () => { await fs.destroy(); await upper.destroy(); await lower.destroy(); });
  return { fs, upper, lower, high, low };
}

const operations = ["create", "publish", "publishBatch", "unlink", "setattr", "link", "rmdir"] as const;
type Operation = typeof operations[number];
async function mutate(fs: FuseFileSystem, operation: Operation, entry: FuseEntry) {
  const expected = entry.attr.revision!;
  switch (operation) {
    case "create": {
      const created = await fs.create!(fs.root, bytes("entry"), { flag: "w", expected });
      await fs.release(created.ino, created.fh);
      return;
    }
    case "publish": await fs.publish!(fs.root, bytes("entry"), content(), { expected }); return;
    case "publishBatch": await fs.publishBatch!([{ parent: fs.root, name: bytes("entry"), source: content(), expected }]); return;
    case "unlink": await fs.unlink!(fs.root, bytes("entry"), { expected }); return;
    case "setattr": await fs.setattr!(entry.ino, { mode: 0o640 }, undefined, { expected }); return;
    case "link": {
      const source = await fs.lookup(fs.root, bytes("source"));
      await fs.link!(source.ino, fs.root, bytes("entry"), { expected });
      return;
    }
    case "rmdir": await fs.rmdir!(fs.root, bytes("entry"), { expected });
  }
}

for (const layer of ["upper", "lower"] as const) {
  for (const operation of operations) {
    test(`overlay ${operation} accepts a valid ${layer} receipt issued before a fresh observation`, async () => {
      const fixture_ = fixture(), { fs } = fixture_, backing = fixture_[layer];
      if (operation === "rmdir") await backing.mkdir!(backing.root, bytes("entry"), 0o755);
      else await writeFuseFile(backing, "/entry", bytes("original"));
      if (operation === "link") await writeFuseFile(backing, "/source", bytes("source"));
      const entry = await fs.lookup(fs.root, bytes("entry"));
      assert.notEqual((await fs.getattr(entry.ino)).revision, entry.attr.revision);
      await mutate(fs, operation, entry);
      if (operation === "unlink" || operation === "rmdir") await assert.rejects(fs.lookup(fs.root, bytes("entry")), { code: "ENOENT" });
      else if (operation === "setattr") assert.equal((await fs.getattr(entry.ino)).mode! & 0o777, 0o640);
      else assert.deepEqual(await readFuseFile(fs, "/entry"), bytes(operation === "create" ? "" : operation === "link" ? "source" : "replacement"));
    });
  }
}

for (const operation of operations) {
  test(`overlay ${operation} retains the lower state captured before guarded observation awaits`, async () => {
    const { fs, lower, upper, low } = fixture();
    if (operation === "rmdir") await lower.mkdir!(lower.root, bytes("entry"), 0o755);
    else await writeFuseFile(lower, "/entry", bytes("original"));
    if (operation === "link") await writeFuseFile(lower, "/source", bytes("source"));
    const entry = await fs.lookup(fs.root, bytes("entry"));
    let raced = false;
    low.hooks.afterGetattr = async (ino, expected) => {
      if (!expected) return;
      delete low.hooks.afterGetattr;
      raced = true;
      await lower.setattr!(ino, { mode: 0o600 });
    };
    await assert.rejects(mutate(fs, operation, entry), { code: "EAGAIN" });
    assert.equal(raced, true);
    await assert.rejects(upper.lookup(upper.root, bytes("entry")), { code: "ENOENT" });
    assert.equal((await fs.lookup(fs.root, bytes("entry"))).attr.mode! & 0o777, 0o600);
  });
}

test("overlay guarded getters validate selected backing receipts, foreign inodes, and directory generations", async () => {
  const { fs, lower } = fixture();
  await writeFuseFile(lower, "/entry", bytes("original"));
  await writeFuseFile(lower, "/other", bytes("other"));
  const entry = await fs.lookup(fs.root, bytes("entry")), other = await fs.lookup(fs.root, bytes("other"));
  const root = await fs.getattr(fs.root);
  await fs.getattr(entry.ino, undefined, { expected: entry.attr.revision! });
  await assert.rejects(fs.getattr(other.ino, undefined, { expected: entry.attr.revision! }), { code: "EAGAIN" });
  await assert.rejects(fs.getattr(entry.ino, undefined, { expected: {} as FuseRevision }), { code: "EAGAIN" });
  const held = await fs.open(entry.ino);
  await fs.setattr!(entry.ino, { mode: 0o640 });
  await fs.getattr(entry.ino, held, { expected: entry.attr.revision! });
  await assert.rejects(fs.getattr(entry.ino, undefined, { expected: entry.attr.revision! }), { code: "EAGAIN" });
  await fs.mkdir!(fs.root, bytes("new"), 0o755);
  await assert.rejects(fs.getattr(fs.root, undefined, { expected: root.revision! }), { code: "EAGAIN" });
});

test("overlay materializes lower rename trees using private inspection receipts", async () => {
  const { fs, lower } = fixture();
  const directory = await lower.mkdir!(lower.root, bytes("entry"), 0o755);
  await writeFuseFile(lower, "/entry/child", bytes("original"));
  await lower.forget(directory.ino, 1);
  await fs.rename!(fs.root, bytes("entry"), fs.root, bytes("moved"));
  assert.deepEqual(await readFuseFile(fs, "/moved/child"), bytes("original"));
  await assert.rejects(fs.lookup(fs.root, bytes("entry")), { code: "ENOENT" });
});

test("overlay keeps lower-parent batch publication unsupported", async () => {
  const { fs, lower } = fixture();
  await lower.mkdir!(lower.root, bytes("directory"), 0o755);
  const directory = await fs.lookup(fs.root, bytes("directory"));
  await assert.rejects(fs.publishBatch!([{ parent: directory.ino, name: bytes("entry"), source: content(), expected: null }]), { code: "ENOTSUP" });
});

for (const layer of ["upper", "lower"] as const) {
  test(`overlay publication preserves original ${layer} backup receipts`, async () => {
    const fixture_ = fixture(), { fs } = fixture_, backing = fixture_[layer];
    await writeFuseFile(backing, "/entry", bytes("original"));
    await writeFuseFile(backing, "/backup", bytes("previous"));
    const entry = await fs.lookup(fs.root, bytes("entry")), backup = await fs.lookup(fs.root, bytes("backup"));
    await fs.publish!(fs.root, bytes("entry"), content(), { expected: entry.attr.revision!,
      backup: { parent: fs.root, name: bytes("backup"), expected: backup.attr.revision! } });
    assert.deepEqual(await readFuseFile(fs, "/entry"), bytes("replacement"));
    assert.deepEqual(await readFuseFile(fs, "/backup"), bytes("original"));
  });
}

for (const operation of operations) {
  test(`overlay ${operation} forwards the original upper receipt after observation`, async () => {
    const { fs, upper, high } = fixture();
    if (operation === "rmdir") await upper.mkdir!(upper.root, bytes("entry"), 0o755);
    else await writeFuseFile(upper, "/entry", bytes("original"));
    if (operation === "link") await writeFuseFile(upper, "/source", bytes("source"));
    const entry = await fs.lookup(fs.root, bytes("entry"));
    let raced = false;
    high.hooks.afterGetattr = async (ino, expected) => {
      if (!expected) return;
      delete high.hooks.afterGetattr;
      raced = true;
      await upper.setattr!(ino, { mode: 0o600 });
    };
    await assert.rejects(mutate(fs, operation, entry), { code: "EAGAIN" });
    assert.equal(raced, true);
    assert.equal((await fs.lookup(fs.root, bytes("entry"))).attr.mode! & 0o777, 0o600);
  });
}

test("overlay rename rollback removes owned copies with private commit guards", async () => {
  const { fs, lower, upper, high } = fixture();
  await lower.mkdir!(lower.root, bytes("entry"), 0o755);
  await writeFuseFile(lower, "/entry/child", bytes("original"));
  high.fs.rename = async () => { throw new FsError("EAGAIN"); };
  await assert.rejects(fs.rename!(fs.root, bytes("entry"), fs.root, bytes("moved")), { code: "EAGAIN" });
  await assert.rejects(upper.lookup(upper.root, bytes("entry")), { code: "ENOENT" });
  assert.deepEqual(await readFuseFile(fs, "/entry/child"), bytes("original"));
});

test("overlay guarded getter detects copy-up while awaiting the backing observation", async () => {
  const { fs, lower, low } = fixture();
  await writeFuseFile(lower, "/entry", bytes("original"));
  const entry = await fs.lookup(fs.root, bytes("entry"));
  low.hooks.afterGetattr = async (_ino, expected) => {
    if (!expected) return;
    delete low.hooks.afterGetattr;
    await fs.setattr!(entry.ino, { mode: 0o640 });
  };
  await assert.rejects(fs.getattr(entry.ino, undefined, { expected: entry.attr.revision! }), { code: "EAGAIN" });
});

test("overlay guarded metadata preserves cancellation after an awaited observation", async () => {
  const { fs, lower, low } = fixture(), controller = new AbortController(), reason = new Error("cancelled");
  await writeFuseFile(lower, "/entry", bytes("original"));
  const entry = await fs.lookup(fs.root, bytes("entry"));
  low.hooks.afterGetattr = async (_ino, expected) => { if (expected) controller.abort(reason); };
  await assert.rejects(fs.getattr(entry.ino, undefined, { expected: entry.attr.revision!, signal: controller.signal }), error => error === reason);
});

for (const operation of ["unlink", "rmdir"] as const) {
  test(`overlay lower ${operation} returns a publicly valid parent receipt`, async () => {
    const { fs, lower } = fixture();
    if (operation === "rmdir") await lower.mkdir!(lower.root, bytes("entry"), 0o755);
    else await writeFuseFile(lower, "/entry", bytes("original"));
    const removed = await fs[operation]!(fs.root, bytes("entry"), { returnReceipt: true });
    assert.ok(removed?.parent.revision);
    await fs.getattr(fs.root, undefined, { expected: removed.parent.revision });
  });
}
