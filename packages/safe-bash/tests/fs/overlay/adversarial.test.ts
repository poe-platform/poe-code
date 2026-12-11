import { accessFusePath, readFuseFileStream, readlinkFusePath, realpathFusePath, removeFusePath, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { openFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createNodeFsBridge } from "@poe-code/safe-fs/node";
import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes, FsError, toByteSource } from "../../../src/contracts/index.js";
import type { FsOptions } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { decode, deferred, encode, errno, fixture, immutable, snapshot, wrapped } from "./helpers.js";

test("upper-first reads and merged typed listings do not mutate lower", async (context) => {
  const { overlay } = await fixture(context, async (lower, upper) => {
    await mkdirFusePath(lower, "/dir");
    await mkdirFusePath(upper, "/dir");
    await writeFuseFile(lower, "/dir/shared", encode("lower"));
    await writeFuseFile(upper, "/dir/shared", encode("upper"));
    await writeFuseFile(lower, "/dir/lower", encode("lower-only"));
    await mkdirFusePath(upper, "/dir/upper");
  });
  assert.equal(decode(await readFuseFile(overlay, "/dir/shared")), "upper");
  assert.deepEqual((await readFuseDirectory(overlay, "/dir")).map(entry => ({ name: decode(entry.name), type: entry.type })).sort((a, b) => a.name.localeCompare(b.name)), [
    { name: "lower", type: "file" }, { name: "shared", type: "file" }, { name: "upper", type: "directory" },
  ]);
  const returned = await readFuseDirectory(overlay, "/dir");
  returned.length = 0;
  assert.equal((await readFuseDirectory(overlay, "/dir")).length, 3);
});

test("whiteouts survive repeated upper recreation and deletion", async (context) => {
  const { overlay, upper } = await fixture(context, async (lower) => { await writeFuseFile(lower, "/file", encode("lower")); });
  for (let iteration = 0; iteration < 5; iteration++) {
    await removeFusePath(overlay, "/file");
    await assert.rejects(statFusePath(overlay, "/file"), errno("ENOENT"));
    await writeFuseFile(overlay, "/file", encode(`upper-${iteration}`), { flag: "wx" });
    assert.equal(decode(await readFuseFile(overlay, "/file")), `upper-${iteration}`);
  }
  assert.equal(decode(await readFuseFile(upper, "/file")), "upper-4");
});

test("delete/recreate directories stay opaque at every depth", async (context) => {
  const { overlay } = await fixture(context, async (lower) => {
    await mkdirFusePath(lower, "/tree/sub", { recursive: true });
    await writeFuseFile(lower, "/tree/sub/hidden", encode("lower"));
    await writeFuseFile(lower, "/tree/hidden", encode("lower"));
    await writeFuseFile(lower, "/tree-other", encode("sibling"));
  });
  await removeFusePath(overlay, "/tree", { recursive: true });
  await mkdirFusePath(overlay, "/tree/sub", { recursive: true });
  assert.deepEqual((await readFuseDirectory(overlay, "/tree")).map(entry => ({ name: decode(entry.name), type: entry.type })), [{ name: "sub", type: "directory" }]);
  assert.deepEqual(await readFuseDirectory(overlay, "/tree/sub"), []);
  await assert.rejects(readFuseFile(overlay, "/tree/sub/hidden"), errno("ENOENT"));
  assert.equal(decode(await readFuseFile(overlay, "/tree-other")), "sibling");
});

test("lower parents copy up with mode and untouched file metadata", async (context) => {
  const { overlay, upper } = await fixture(context, async (lower) => {
    await mkdirFusePath(lower, "/parent/sub", { recursive: true, mode: 0o750 });
    await writeFuseFile(lower, "/parent/sub/file", encode("lower"), { mode: 0o640 });
    await setattrFusePath(lower, "/parent/sub/file", { atimeNs: 123000000n, mtimeNs: 456000000n });
  });
  await setattrFusePath(overlay, "/parent/sub/file", { mode: 0o600 });
  assert.equal((await statFusePath(upper, "/parent")).mode! & 0o7777, 0o750);
  assert.equal((await statFusePath(upper, "/parent/sub")).mode! & 0o7777, 0o750);
  assert.equal((await statFusePath(upper, "/parent/sub/file")).mtimeNs, 456000000n);
  assert.equal(decode(await readFuseFile(upper, "/parent/sub/file")), "lower");
});

test("lower links read upper replacements and writes copy up overlay targets", async (context) => {
  const { overlay, upper } = await fixture(context, async (lower, upper) => {
    await mkdirFusePath(lower, "/target");
    await writeFuseFile(lower, "/target/file", encode("lower"));
    await symlinkFusePath(lower, "/target", "/alias");
    await mkdirFusePath(upper, "/target");
    await writeFuseFile(upper, "/target/file", encode("upper"));
  });
  assert.equal(decode(await readFuseFile(overlay, "/alias/file")), "upper");
  await writeFuseFile(overlay, "/alias/file", encode("!"), { flag: "a" });
  assert.equal(decode(await readFuseFile(upper, "/target/file")), "upper!");
  await assert.rejects(statFusePath(upper, "/alias", {followFinal:false}), errno("ENOENT"));
  await removeFusePath(overlay, "/target/file");
  await assert.rejects(readFuseFile(overlay, "/alias/file"), errno("ENOENT"));
  await writeFuseFile(overlay, "/alias/file", encode("new"));
  assert.equal(decode(await readFuseFile(overlay, "/target/file")), "new");
});

test("upper links cannot bypass lower target whiteouts", async (context) => {
  const { overlay, upper, backing } = await fixture(context, async (lower, upper) => {
    await writeFuseFile(lower, "/target", encode("secret"));
    await symlinkFusePath(upper, "/target", "/alias");
  });
  await removeFusePath(overlay, "/target");
  await assert.rejects(readFuseFile(overlay, "/alias"), errno("ENOENT"));
  await assert.rejects(writeFuseFile(overlay, "/alias", encode("bad"), { flag: "wx" }), errno("EEXIST"));
  await assert.rejects(statFusePath(upper, "/target"), errno("ENOENT"));
  await writeFuseFile(overlay, "/alias", encode("created through link"));
  assert.equal(decode(await readFuseFile(upper, "/target")), "created through link");
  await writeFuseFile(overlay, "/alias", encode("new"));
  assert.equal(decode(await readFuseFile(overlay, "/target")), "new");
  await removeFusePath(overlay, "/target");
  await assert.rejects(readFuseFile(overlay, "/alias"), errno("ENOENT"));
  assert.equal(decode(await readFuseFile(backing, "/target")), "secret");
  assert.equal(await readlinkFusePath(upper, "/alias"), "/target");
});

test("shadowed lower symlink directories never contribute children", async (context) => {
  const { overlay } = await fixture(context, async (lower, upper) => {
    await mkdirFusePath(lower, "/secret/deep", { recursive: true });
    await writeFuseFile(lower, "/secret/deep/file", encode("hidden"));
    await symlinkFusePath(lower, "/secret", "/shadow");
    await mkdirFusePath(upper, "/shadow/deep", { recursive: true });
  });
  assert.deepEqual(await readFuseDirectory(overlay, "/shadow/deep"), []);
  await assert.rejects(readFuseFile(overlay, "/shadow/deep/file"), errno("ENOENT"));
});

test("lower path probing stops before any shadowed symlink ancestor", async () => {
  const backing = createMemoryFuseFileSystem();
  const upper = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/secret/deep", { recursive: true });
  await symlinkFusePath(backing, "/secret", "/shadow");
  await mkdirFusePath(upper, "/shadow/deep", { recursive: true });
  const lower = wrapped(immutable(backing).lower, {
    readlink: async () => { assert.fail("must not follow the shadowed lower symlink"); },
  });
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  await assert.rejects(statFusePath(overlay, "/shadow/deep/missing"), errno("ENOENT"));
});

test("symlink loops spanning both layers are bounded", async (context) => {
  const { overlay } = await fixture(context, async (lower, upper) => {
    await symlinkFusePath(lower, "/upper", "/lower");
    await symlinkFusePath(upper, "/lower", "/upper");
  });
  await assert.rejects(statFusePath(overlay, "/lower"), errno("ELOOP"));
  await assert.rejects(writeFuseFile(overlay, "/lower", encode("bad")), errno("ELOOP"));
  assert.equal((await statFusePath(overlay, "/lower", { followFinal: false })).type, "symlink");
  await removeFusePath(overlay, "/lower");
  await assert.rejects(statFusePath(overlay, "/upper"), errno("ENOENT"));
});

test("renaming a lower symlink moves the link, not its target", async (context) => {
  const { overlay, backing } = await fixture(context, async (lower) => {
    await writeFuseFile(lower, "/target", encode("value"));
    await symlinkFusePath(lower, "/target", "/link");
  });
  const before = await statFusePath(backing, "/link", {followFinal:false});
  await renameFusePath(overlay, "/link", "/moved");
  assert.equal(await readlinkFusePath(overlay, "/moved"), "/target");
  const after = await statFusePath(overlay, "/moved", { followFinal: false });
  for (const key of ["mode", "atimeNs", "mtimeNs"] as const) assert.equal(after[key], before[key]);
  await assert.rejects(statFusePath(overlay, "/link", { followFinal: false }), errno("ENOENT"));
  assert.equal(decode(await readFuseFile(overlay, "/target")), "value");
});

test("merged directory rename preserves whiteouts without resurrection", async (context) => {
  const { overlay } = await fixture(context, async (lower, upper) => {
    await mkdirFusePath(lower, "/tree/sub", { recursive: true });
    await writeFuseFile(lower, "/tree/deleted", encode("hidden"));
    await writeFuseFile(lower, "/tree/sub/deleted", encode("hidden"));
    await writeFuseFile(lower, "/tree/sub/visible", encode("lower"));
    await mkdirFusePath(upper, "/tree");
    await writeFuseFile(upper, "/tree/upper", encode("upper"));
    await mkdirFusePath(lower, "/destination");
    await writeFuseFile(lower, "/destination/old", encode("hidden destination"));
  });
  await removeFusePath(overlay, "/tree/deleted");
  await removeFusePath(overlay, "/tree/sub/deleted");
  await removeFusePath(overlay, "/destination/old");
  await renameFusePath(overlay, "/tree", "/destination");
  assert.deepEqual((await readFuseDirectory(overlay, "/destination")).map(entry => ({ name: decode(entry.name), type: entry.type })).sort((a, b) => a.name.localeCompare(b.name)), [{ name: "sub", type: "directory" }, { name: "upper", type: "file" }]);
  assert.deepEqual((await readFuseDirectory(overlay, "/destination/sub")).map(entry => ({ name: decode(entry.name), type: entry.type })), [{ name: "visible", type: "file" }]);
  assert.equal(decode(await readFuseFile(overlay, "/destination/sub/visible")), "lower");
  await mkdirFusePath(overlay, "/tree/sub", { recursive: true });
  assert.deepEqual(await readFuseDirectory(overlay, "/tree/sub"), []);
  await removeFusePath(overlay, "/destination", { recursive: true });
  await mkdirFusePath(overlay, "/destination");
  assert.deepEqual(await readFuseDirectory(overlay, "/destination"), []);
});

test("multiple directory moves and recreation never reveal old lower children", async (context) => {
  const { overlay } = await fixture(context, async (lower) => {
    await mkdirFusePath(lower, "/one/sub", { recursive: true });
    await writeFuseFile(lower, "/one/sub/file", encode("value"));
    await writeFuseFile(lower, "/one/sub/removed", encode("hidden"));
  });
  await removeFusePath(overlay, "/one/sub/removed");
  await renameFusePath(overlay, "/one", "/two");
  await renameFusePath(overlay, "/two/sub", "/three");
  await renameFusePath(overlay, "/three", "/one");
  assert.deepEqual((await readFuseDirectory(overlay, "/one")).map(entry => ({ name: decode(entry.name), type: entry.type })), [{ name: "file", type: "file" }]);
  await removeFusePath(overlay, "/one/file");
  await mkdirFusePath(overlay, "/two/sub");
  assert.deepEqual(await readFuseDirectory(overlay, "/two/sub"), []);
  assert.deepEqual(await readFuseDirectory(overlay, "/one"), []);
});

test("whiteout state is instance-local, explicitly not a persistent format", async (context) => {
  const { overlay, upper, lower } = await fixture(context, async (backing) => { await writeFuseFile(backing, "/file", encode("lower")); });
  await removeFusePath(overlay, "/file");
  await assert.rejects(statFusePath(overlay, "/file"), errno("ENOENT"));
  const reopened = createOverlayFuseFileSystem({ upper, lower });
  assert.equal(decode(await readFuseFile(reopened, "/file")), "lower");
});

for (const failure of ["source", "publish"] as const) {
  test(`failed ${failure} keeps old content and allows retry`, async () => {
    const backing = createMemoryFuseFileSystem();
    const storage = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", encode("old"));
    const before = await snapshot(backing);
    const { lower, mutations } = immutable(backing);
    let broken = true;
    const upper = wrapped(storage, {});
    const publish = upper.publish!;
    upper.publish = async (parent, name, source, options) => {
        if (broken && failure === "publish") throw new FsError("EIO");
        return publish(parent, name, (async function* () {
          for await (const chunk of source) {
            yield chunk;
            if (broken && failure === "source") throw new FsError("ENOSPC");
          }
        })(), options);
    };
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    await assert.rejects(writeFuseFile(overlay, "/file", encode("!"), { flag: "a" }), errno(failure === "source" ? "ENOSPC" : "EIO"));
    assert.equal(decode(await readFuseFile(overlay, "/file")), "old");
    assert.deepEqual(await readFuseDirectory(storage, "/"), []);
    broken = false;
    await writeFuseFile(overlay, "/file", encode("!"), { flag: "a" });
    assert.equal(decode(await readFuseFile(overlay, "/file")), "old!");
    assert.deepEqual(mutations, []);
    assert.deepEqual(await snapshot(backing), before);
  });
}

test("failed rename materialization keeps source tree and deleted children hidden", async () => {
  const backing = createMemoryFuseFileSystem();
  const storage = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/tree");
  await writeFuseFile(backing, "/tree/first", encode("one"));
  await writeFuseFile(backing, "/tree/second", encode("two"));
  await writeFuseFile(backing, "/tree/deleted", encode("hidden"));
  const before = await snapshot(backing);
  const { lower, mutations } = immutable(backing);
  let broken = true;
  const upper = wrapped(storage, {});
  const publish = upper.publish!;
  upper.publish = async (parent, name, source, options) => {
      if (broken && decode(name) === "second") throw new FsError("EIO");
      return publish(parent, name, source, options);
  };
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  await removeFusePath(overlay, "/tree/deleted");
  await assert.rejects(renameFusePath(overlay, "/tree", "/moved"), errno("EIO"));
  assert.deepEqual((await readFuseDirectory(overlay, "/tree")).map(entry => ({ name: decode(entry.name), type: entry.type })), [{ name: "first", type: "file" }, { name: "second", type: "file" }]);
  await assert.rejects(statFusePath(overlay, "/moved"), errno("ENOENT"));
  broken = false;
  await renameFusePath(overlay, "/tree", "/moved");
  assert.equal(decode(await readFuseFile(overlay, "/moved/second")), "two");
  await assert.rejects(statFusePath(overlay, "/moved/deleted"), errno("ENOENT"));
  assert.deepEqual(mutations, []);
  assert.deepEqual(await snapshot(backing), before);
});

test("failed final rename leaves both source and destination intact", async () => {
  const lower = createMemoryFuseFileSystem();
  const storage = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/source", encode("source"));
  await writeFuseFile(lower, "/destination", encode("destination"));
  let broken = true;
  const upper = wrapped(storage, {});
  const rename = upper.rename!;
  upper.rename = async (parent, name, newParent, newName, options) => {
      if (broken && decode(name) === "source" && decode(newName) === "destination") throw new FsError("EIO");
      return rename(parent, name, newParent, newName, options);
  };
  const overlay = createOverlayFuseFileSystem({ upper, lower: immutable(lower).lower });
  await assert.rejects(renameFusePath(overlay, "/source", "/destination"), errno("EIO"));
  assert.equal(decode(await readFuseFile(overlay, "/source")), "source");
  assert.equal(decode(await readFuseFile(overlay, "/destination")), "destination");
  broken = false;
  await renameFusePath(overlay, "/source", "/destination");
  assert.equal(decode(await readFuseFile(overlay, "/destination")), "source");
});

test("release failure cannot expose removed inodes or undo committed whiteouts", async () => {
  const storage = createMemoryFuseFileSystem();
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", encode("lower"));
  const failure = new FsError("EIO");
  const upper = wrapped(storage, {});
  const release = upper.release;
  upper.release = async (ino, fh, options) => {
      await release(ino, fh, options);
      throw failure;
  };
  const overlay = createOverlayFuseFileSystem({ upper, lower: immutable(backing).lower });
  await writeFuseFile(storage, "/file", encode("upper"));
  const held = await openFuseFile(overlay, "/file", { flag: "r" });
  await removeFusePath(overlay, "/file");
  assert.deepEqual(await readFuseDirectory(overlay, "/"), []);
  await assert.rejects(held.release(), error => error === failure);
  assert.deepEqual(await readFuseDirectory(storage, "/"), []);
  await assert.rejects(statFusePath(overlay, "/file"), errno("ENOENT"));
});

test("read errors are not interpreted as absence or permission to create", async () => {
  const upper = createMemoryFuseFileSystem();
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", encode("value"));
  const lower = wrapped(immutable(backing).lower, {});
  const lookup = lower.lookup;
  lower.lookup = async (parent, name, options) => {
    if (decode(name) === "file") throw new FsError("EACCES");
    return lookup(parent, name, options);
  };
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  await assert.rejects(writeFuseFile(overlay, "/file", encode("bad"), { flag: "wx" }), errno("EACCES"));
  assert.deepEqual(await readFuseDirectory(upper, "/"), []);
});

test("optional capabilities reject unsupported operations honestly", async () => {
  const storage = createMemoryFuseFileSystem();
  const upper = wrapped(storage, {});
  delete upper.publish;
  delete upper.link;
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", encode("value"));
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  assert.equal(decode(await readFuseFile(overlay, "/file")), "value");
  await assert.rejects(writeFuseFile(overlay, "/file", encode("bad")), errno("ENOTSUP"));
  await assert.rejects(renameFusePath(overlay, "/file", "/new"), errno("ENOTSUP"));
  await assert.rejects(linkFusePath(overlay, "/file", "/new"), errno("ENOTSUP"));
  assert.deepEqual(await readFuseDirectory(storage, "/"), []);
});

test("read-only upper allows overlay reads but rejects modifications", async () => {
  const upper = immutable(createMemoryFuseFileSystem()).lower;
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", encode("value"));
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  assert.equal((await statFusePath(overlay, "/")).atomicPublication, false);
  assert.equal(decode(await readFuseFile(overlay, "/file")), "value");
  await assert.rejects(writeFuseFile(overlay, "/file", encode("bad"), { flag: "a" }), errno("EROFS"));
});

test("upper publication receives the lower timestamps during copy-up", async () => {
  const backing = createMemoryFuseFileSystem();
  const storage = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", encode("value"));
  await setattrFusePath(backing, "/file", { atimeNs: 123n, mtimeNs: 456n });
  let copied = false;
  const upper = wrapped(storage, {});
  const publish = upper.publish!;
  upper.publish = async (parent, name, source, options) => {
    assert.equal(options.atimeNs, 123n);
    assert.equal(options.mtimeNs, 456n);
    copied = true;
    return publish(parent, name, source, options);
  };
  const overlay = createOverlayFuseFileSystem({ upper, lower: immutable(backing).lower });
  await setattrFusePath(overlay, "/file", { mode: 0o600 });
  assert.equal(copied, true);
  assert.equal(decode(await readFuseFile(overlay, "/file")), "value");
  assert.equal((await statFusePath(storage, "/file")).mtimeNs, 456n);
});

test("copy-up rejects hardlinked files rather than breaking aliases", async (context) => {
  const { overlay } = await fixture(context, async (lower) => {
    await writeFuseFile(lower, "/one", encode("value"));
    await linkFusePath(lower, "/one", "/two");
  });
  await assert.rejects(writeFuseFile(overlay, "/one", encode("bad"), { flag: "a" }), errno("ENOTSUP"));
  await assert.rejects(renameFusePath(overlay, "/one", "/three"), errno("ENOTSUP"));
  assert.equal(decode(await readFuseFile(overlay, "/two")), "value");
});

test("buffer limits cover publication, bounded reads, and copy-up", async (context) => {
  const { overlay } = await fixture(context, async (lower) => { await writeFuseFile(lower, "/file", encode("12345")); }, 4);
  await assert.rejects(readFuseFile(overlay, "/file", { maxBytes: 4 }), errno("EFBIG"));
  await assert.rejects(overlay.publish!(overlay.root, encode("large"), toByteSource("12345"), { expected: null }), errno("EFBIG"));
  await assert.rejects(writeFuseFile(overlay, "/file", encode("x")), errno("EFBIG"));
  await assert.rejects(setattrFusePath(overlay, "/file", { size: BigInt(5) }), errno("EFBIG"));
  await writeFuseFile(overlay, "/small", encode("123"));
  await assert.rejects(readFuseFile(overlay, "/small", { maxBytes: 2 }), errno("EFBIG"));
  const small = await statFusePath(overlay, "/small");
  assert.ok(small.revision);
  await assert.rejects(overlay.publish!(overlay.root, encode("small"), toByteSource("12345"), { expected: small.revision }), errno("EFBIG"));
  assert.equal(decode(await readFuseFile(overlay, "/small")), "123");
});

test("a failed stream never publishes even its first chunk", async (context) => {
  const { overlay } = await fixture(context, async (lower) => { await writeFuseFile(lower, "/file", encode("old")); });
  const failure = new Error("source failed");
  const before = await statFusePath(overlay, "/file");
  assert.ok(before.revision);
  await assert.rejects(overlay.publish!(overlay.root, encode("file"), (async function* () { yield encode("partial"); throw failure; })(), { expected: before.revision }), (error: unknown) => error === failure);
  assert.equal(decode(await readFuseFile(overlay, "/file")), "old");
  await assert.rejects(overlay.publish!(overlay.root, encode("new"), (async function* () { yield "not bytes" as unknown as Uint8Array; })(), { expected: null }), TypeError);
  await assert.rejects(statFusePath(overlay, "/new"), errno("ENOENT"));
});

test("source may call overlay; exclusive stream existence is rechecked", async (context) => {
  const { overlay } = await fixture(context);
  await assert.rejects(overlay.publish!(overlay.root, encode("file"), (async function* () {
    await writeFuseFile(overlay, "/file", encode("winner"));
    yield encode("loser");
  })(), { expected: null }), errno("EEXIST"));
  assert.equal(decode(await readFuseFile(overlay, "/file")), "winner");
});

test("concurrent appends and exclusive creates serialize without lost updates", async (context) => {
  const { overlay } = await fixture(context, async (lower) => { await writeFuseFile(lower, "/file", encode("start")); });
  await Promise.all(Array.from({ length: 30 }, () => writeFuseFile(overlay, "/file", toByteSource("!"), { flag: "a" })));
  assert.equal(decode(await readFuseFile(overlay, "/file")), `start${"!".repeat(30)}`);
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => writeFuseFile(overlay, "/exclusive", encode("one"), { flag: "wx" })));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  for (const result of results) if (result.status === "rejected") assert.ok(errno("EEXIST")(result.reason));
});

test("stalled source cancellation is prompt and releases its iterator", async (context) => {
  const { overlay } = await fixture(context, async (lower) => { await writeFuseFile(lower, "/file", encode("old")); });
  const started = deferred<void>();
  const never = deferred<IteratorResult<Uint8Array>>();
  let returned = false;
  const source = { [Symbol.asyncIterator]() { return {
    next: () => { started.resolve(); return never.promise; },
    return: async () => { returned = true; return { done: true as const, value: undefined }; },
  }; } };
  const controller = new AbortController();
  const before = await statFusePath(overlay, "/file");
  assert.ok(before.revision);
  const writing = overlay.publish!(overlay.root, encode("file"), source, { expected: before.revision, signal: controller.signal });
  await started.promise;
  controller.abort(new Error("cancel stream"));
  await assert.rejects(writing, (error: unknown) => error === controller.signal.reason);
  await Promise.resolve();
  assert.ok(returned);
  assert.equal(decode(await readFuseFile(overlay, "/file")), "old");
});

test("cancellation during staged mutation preserves original and passes signal", async () => {
  const controller = new AbortController();
  const storage = createMemoryFuseFileSystem();
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", encode("old"));
  const upper = wrapped(storage, {});
  const publish = upper.publish!;
  upper.publish = async (parent, name, source, options) => {
    assert.ok(options.signal);
    return publish(parent, name, (async function* () {
      for await (const chunk of source) yield chunk;
      controller.abort(new Error("cancel staged write"));
      assert.equal(options.signal!.reason, controller.signal.reason);
    })(), options);
  };
  const overlay = createOverlayFuseFileSystem({ upper, lower: immutable(backing).lower });
  const before = await statFusePath(overlay, "/file");
  assert.ok(before.revision);
  await assert.rejects(overlay.publish!(overlay.root, encode("file"), toByteSource("new"), { expected: before.revision, signal: controller.signal }), (error: unknown) => error === controller.signal.reason);
  assert.equal(decode(await readFuseFile(overlay, "/file")), "old");
  assert.deepEqual(await readFuseDirectory(storage, "/"), []);
});

test("queued cancellation rejects promptly without releasing the active writer", async () => {
  const storage = createMemoryFuseFileSystem();
  const started = deferred<void>();
  const unblock = deferred<void>();
  let blocking = true;
  const upper = wrapped(storage, {});
  const create = upper.create!;
  upper.create = async (parent, name, options) => {
    if (blocking) {
      blocking = false;
      started.resolve();
      await unblock.promise;
    }
    return create(parent, name, options);
  };
  const overlay = createOverlayFuseFileSystem({ upper, lower: createMemoryFuseFileSystem() });
  const writer = writeFuseFile(overlay, "/first", encode("first"));
  await started.promise;
  const controller = new AbortController();
  const queued = writeFuseFile(overlay, "/canceled", encode("bad"), { signal: controller.signal });
  const next = writeFuseFile(overlay, "/second", encode("second"));
  controller.abort(new Error("cancel queued request"));
  await assert.rejects(queued, (error: unknown) => error === controller.signal.reason);
  await assert.rejects(statFusePath(storage, "/second"), errno("ENOENT"));
  unblock.resolve();
  await Promise.all([writer, next]);
  assert.deepEqual((await readFuseDirectory(overlay, "/")).map(entry => ({ name: decode(entry.name), type: entry.type })), [{ name: "first", type: "file" }, { name: "second", type: "file" }]);
});

test("aborting parent copy-up does not publish a child creation", async () => {
  const storage = createMemoryFuseFileSystem();
  const backing = createMemoryFuseFileSystem();
  const controller = new AbortController();
  await mkdirFusePath(backing, "/parent");
  await writeFuseFile(backing, "/parent/file", encode("value"));
  const upper = wrapped(storage, {});
  const mkdir = upper.mkdir!;
  upper.mkdir = async (parent, name, mode, options) => {
    const entry = await mkdir(parent, name, mode, options);
    if (decode(name) === "parent") controller.abort(new Error("cancel after parent copy-up"));
    return entry;
  };
  const overlay = createOverlayFuseFileSystem({ upper, lower: immutable(backing).lower });
  await assert.rejects(writeFuseFile(overlay, "/parent/new", encode("bad"), { signal: controller.signal }), (error: unknown) => error === controller.signal.reason);
  await assert.rejects(statFusePath(overlay, "/parent/new"), errno("ENOENT"));
  assert.equal(decode(await readFuseFile(overlay, "/parent/file")), "value");
});

test("truncate uses native setattr and zero-fills extension", async () => {
  const storage = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper: storage, lower: createMemoryFuseFileSystem() });
  await writeFuseFile(overlay, "/file", encode("value"));
  await setattrFusePath(overlay, "/file", { size: BigInt(7) });
  assert.deepEqual(await readFuseFile(overlay, "/file"), new Uint8Array([118, 97, 108, 117, 101, 0, 0]));
});

test("copy-up refuses multiple lower hardlinks reported by getattr", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", encode("value"));
  const lower = wrapped(immutable(backing).lower, {});
  const getattr = lower.getattr;
  lower.getattr = async (ino, fh, options) => {
    const stat = await getattr(ino, fh, options);
    return stat.type === "file" ? { ...stat, nlink: 2n } : stat;
  };
  const upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  await assert.rejects(writeFuseFile(overlay, "/file", encode("bad"), { flag: "a" }), errno("ENOTSUP"));
  assert.deepEqual(await readFuseDirectory(upper, "/"), []);
});

test("read-stream output stays isolated from later writes and yielded chunk edits", async (context) => {
  const { overlay } = await fixture(context);
  await writeFuseFile(overlay, "/file", encode("123456"));
  const iterator = readFuseFileStream(overlay, "/file", { chunkSize: 2 })[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.ok(!first.done);
  first.value.fill(0);
  const before = await statFusePath(overlay, "/file");
  assert.ok(before.revision);
  const published = await overlay.publish!(overlay.root, encode("file"), toByteSource("changed"), { expected: before.revision });
  await overlay.forget(published.ino, 1);
  const second = await iterator.next();
  assert.ok(!second.done);
  assert.equal(decode(second.value), "34");
  assert.equal(decode(await readFuseFile(overlay, "/file")), "changed");
  await iterator.return?.(undefined);
});

const preaborted: Record<string, (overlay: FuseFileSystem, options: FsOptions) => Promise<unknown>> = {
  readFile: (overlay, options) => readFuseFile(overlay, "/file", options),
  writeFile: (overlay, options) => writeFuseFile(overlay, "/file", encode("bad"), options),
  appendFile: (overlay, options) => writeFuseFile(overlay, "/file", encode("bad"), { ...options, flag: "a" }),
  stat: (overlay, options) => statFusePath(overlay, "/file", options),
  lstat: (overlay, options) => statFusePath(overlay, "/file", { ...options, followFinal: false }),
  readdir: (overlay, options) => readFuseDirectory(overlay, "/", options),
  mkdir: (overlay, options) => mkdirFusePath(overlay, "/new", options),
  rm: (overlay, options) => removeFusePath(overlay, "/file", options),
  rename: (overlay, options) => renameFusePath(overlay, "/file", "/new", options),
  publish: (overlay, options) => overlay.publish!(overlay.root, encode("new"), toByteSource("bad"), { ...options, expected: null }),
  realpath: (overlay, options) => realpathFusePath(overlay, "/file", options),
  access: (overlay, options) => accessFusePath(overlay, "/file", 0, options),
  readlink: (overlay, options) => readlinkFusePath(overlay, "/link", options),
  symlink: (overlay, options) => symlinkFusePath(overlay, "/file", "/new", options),
  link: (overlay, options) => linkFusePath(overlay, "/file", "/new", options),
  chmod: (overlay, options) => setattrFusePath(overlay, "/file", { mode: 0o600 }, options),
  utimes: (overlay, options) => setattrFusePath(overlay, "/file", { atimeNs: 0n, mtimeNs: 0n }, options),
  truncate: (overlay, options) => setattrFusePath(overlay, "/file", { size: BigInt(0) }, options),
  readStream: (overlay, options) => collectBytes(readFuseFileStream(overlay, "/file", options), { maxBytes: 100 }),
  writeStream: (overlay, options) => writeFuseFile(overlay, "/file", toByteSource("bad"), options),
};

for (const [name, operation] of Object.entries(preaborted)) {
  test(`pre-aborted ${name} rejects without modifying either backend`, async (context) => {
    const { overlay, upper } = await fixture(context, async (lower) => {
      await writeFuseFile(lower, "/file", encode("old"));
      await symlinkFusePath(lower, "/file", "/link");
    });
    const signal = AbortSignal.abort(new Error("cancel"));
    await assert.rejects(operation(overlay, { signal }), (error: unknown) => error === signal.reason);
    assert.deepEqual(await readFuseDirectory(upper, "/"), []);
  });
}

test("bounded deterministic operation sequences match a single memory namespace", async (context) => {
  const reference = createMemoryFuseFileSystem();
  const seed = async (backend: FuseFileSystem): Promise<void> => {
    for (const path of ["/one", "/two", "/three"]) {
      await mkdirFusePath(backend, path);
      await writeFuseFile(backend, `${path}/seed`, encode(path));
    }
  };
  const { overlay } = await fixture(context, async (lower) => { await seed(lower); });
  await seed(reference);
  const visible = async (backend: FuseFileSystem, path = "/"): Promise<unknown> => {
    const stat = await statFusePath(backend, path, { followFinal: false });
    if (stat.type === "file") return [...await readFuseFile(backend, path)];
    const entries: Record<string, unknown> = {};
    for (const child of await readFuseDirectory(backend, path)) entries[decode(child.name)] = await visible(backend, path === "/" ? `/${decode(child.name)}` : `${path}/${decode(child.name)}`);
    return entries;
  };
  let state = 87233;
  const next = (limit: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state % limit; };
  const paths = ["/one", "/two", "/three", "/four"];
  for (let iteration = 0; iteration < 180; iteration++) {
    const parent = paths[next(paths.length)]!;
    const other = paths[next(paths.length)]!;
    const path = `${parent}/file-${next(4)}`;
    const choice = next(7);
    const operation = async (backend: FuseFileSystem): Promise<string> => {
      try {
        if (choice === 0) await writeFuseFile(backend, path, encode(`value-${iteration}`));
        if (choice === 1) await writeFuseFile(backend, path, encode("!"), { flag: "a" });
        if (choice === 2) await removeFusePath(backend, path, { force: true });
        if (choice === 3) await mkdirFusePath(backend, parent, { recursive: true });
        if (choice === 4) await renameFusePath(backend, parent, other);
        if (choice === 5) await removeFusePath(backend, parent, { recursive: true, force: true });
        if (choice === 6) await createNodeFsBridge(backend).copyFile(path, `${other}/copied`);
        return "success";
      } catch (error) { if (error instanceof FsError) return error.code; throw error; }
    };
    assert.equal(await operation(overlay), await operation(reference), `operation ${iteration}: ${choice} ${path} ${other}`);
    assert.deepEqual(await visible(overlay), await visible(reference), `namespace after operation ${iteration}`);
  }
});
