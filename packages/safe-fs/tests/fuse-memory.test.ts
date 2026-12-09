import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { BytePath } from "../src/contracts/object.js";
import { readFuseFile, readFuseFileStream, resolveFusePath } from "../src/fs/fuse-runtime.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
const code = (value: string) => (error: unknown) => (error as {code?: string})?.code === value;
const usage = (fs: MemoryFileSystem) => {
  const ledger = Reflect.get(fs, "ledger");
  return [ledger.retainedBytes, ledger.metadataUnits];
};
async function fixture() {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/dir");
  await fs.writeFile("/dir/file", bytes("abcdef"));
  return fs;
}

test("native inode aliases share identity, retain independently, and bypass pathname reads", async () => {
  const fs = await fixture();
  await fs.link("/dir/file", "/alias");
  const core = fs.fuse!;
  const before = usage(fs);
  const dir = await core.lookup(core.root, bytes("dir"));
  const entry = await core.lookup(dir.ino, bytes("file"));
  const alias = await core.lookup(core.root, bytes("alias"));
  assert.equal(entry.ino, alias.ino);
  assert.equal(entry.attr.size, 6n);
  fs.readFile = async () => { throw new Error("legacy read"); };
  fs.openReadFile = async () => { throw new Error("legacy retained read"); };
  fs.open = async () => { throw new Error("legacy open"); };
  fs.stat = async () => { throw new Error("legacy stat"); };
  assert.equal(text(await readFuseFile(core, "/dir/file")), "abcdef");
  await core.forget(entry.ino, 2);
  await core.forget(dir.ino, 1);
  assert.deepEqual(usage(fs), before);
});

test("open pin survives forget, rename and unlink, then stale identities stay dead", async () => {
  const fs = new MemoryFileSystem();
  await fs.writeFile("/file", bytes("original"));
  const core = fs.fuse!;
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino);
  await core.forget(entry.ino, 1);
  await fs.rename("/file", "/renamed");
  await fs.unlink("/renamed");
  assert.equal((await core.getattr(entry.ino, fh)).nlink, 0n);
  assert.equal(text(await core.read(entry.ino, fh, 1n, 3)), "rig");
  await core.release(entry.ino, fh);
  await fs.writeFile("/replacement", bytes("new"));
  await assert.rejects(core.getattr(entry.ino), code("EBADF"));
  await assert.rejects(core.release(entry.ino, fh), code("EBADF"));
  const next = await core.lookup(core.root, bytes("replacement"));
  assert.notEqual(next.ino, entry.ino);
  await core.forget(next.ino, 1);
});

test("forget validates counts without losing live pins and tokens are owner qualified", async () => {
  const fs = await fixture();
  const core = fs.fuse!;
  const entry = await core.lookup(core.root, bytes("dir"));
  await assert.rejects(core.forget(entry.ino, 2), code("EINVAL"));
  await assert.rejects(core.forget(entry.ino, -1), code("EINVAL"));
  assert.equal((await core.getattr(entry.ino)).type, "directory");
  const other = new MemoryFileSystem().fuse!;
  await assert.rejects(other.getattr(entry.ino), code("EBADF"));
  await core.forget(entry.ino, 1);
  await assert.rejects(core.forget(entry.ino, 1), code("EBADF"));
  const again = await core.lookup(core.root, bytes("dir"));
  assert.notEqual(again.ino, entry.ino);
  await core.forget(again.ino, 1);
});

test("shared traversal preserves symlink-relative dotdot and directory requirements", async () => {
  const fs = await fixture();
  await fs.mkdir("/dir/sub");
  await fs.symlink("dir/sub", "/link");
  await fs.symlink("/dir/file", "/absolute");
  const core = fs.fuse!;
  const before = usage(fs);
  assert.equal(text(await readFuseFile(core, "/link/../file")), "abcdef");
  assert.equal(text(await readFuseFile(core, "/absolute")), "abcdef");
  await assert.rejects(readFuseFile(core, "/absolute/"), code("ENOTDIR"));
  await assert.rejects(readFuseFile(core, "/dir/file/.."), code("ENOTDIR"));
  const link = await resolveFusePath(core, "/absolute", { followFinal: false });
  assert.equal(link.attr.type, "symlink");
  await link.forget();
  await link.forget();
  assert.deepEqual(usage(fs), before);
});

test("symlink loops and supported byte names fail without retention leaks", async () => {
  const fs = await fixture();
  await fs.symlink("b", "/a");
  await fs.symlink("a", "/b");
  await fs.writeFile("/é", bytes("utf8"));
  const core = fs.fuse!;
  const before = usage(fs);
  await assert.rejects(readFuseFile(core, "/a"), code("ELOOP"));
  assert.equal(text(await readFuseFile(core, new BytePath(bytes("/é")))), "utf8");
  await assert.rejects(core.lookup(core.root, Uint8Array.of(255)), code("ENOTSUP"));
  for (const name of ["", "a/b", "a\0b"]) await assert.rejects(core.lookup(core.root, bytes(name)), code("EINVAL"));
  assert.deepEqual(usage(fs), before);
});

test("cancellation after lookup and open settles every acquired reference", async () => {
  for (const phase of ["lookup", "open"] as const) {
    const fs = await fixture();
    const before = usage(fs);
    const core = fs.fuse!;
    const controller = new AbortController();
    const reason = new Error(phase);
    const wrapped: FuseFileSystem = { ...core,
      async lookup(...args) { const entry = await core.lookup(...args); if (phase === "lookup") controller.abort(reason); return entry; },
      async open(...args) { const fh = await core.open(...args); if (phase === "open") controller.abort(reason); return fh; },
    };
    await assert.rejects(readFuseFile(wrapped, "/dir/file", { signal: controller.signal }), error => error === reason);
    assert.deepEqual(usage(fs), before);
  }
});

test("stream early return and range reads release pins without materializing the file", async () => {
  const fs = await fixture();
  const core = fs.fuse!;
  const before = usage(fs);
  const stream = readFuseFileStream(core, "/dir/file", { start: 1, endExclusive: 5, chunkSize: 2 });
  assert.equal(text((await stream.next()).value!), "bc");
  await stream.return(undefined);
  assert.deepEqual(usage(fs), before);
  const chunks: string[] = [];
  for await (const chunk of readFuseFileStream(core, "/dir/file", { start: 1, endExclusive: 5, chunkSize: 2 })) chunks.push(text(chunk));
  assert.deepEqual(chunks, ["bc", "de"]);
  assert.deepEqual(usage(fs), before);
});

test("whole-file caps precede reads, malformed oversized replies fail, and cleanup preserves read errors", async () => {
  const fs = await fixture();
  const core = fs.fuse!;
  const before = usage(fs);
  let reads = 0;
  const watched: FuseFileSystem = { ...core, async read(...args) { reads++; return core.read(...args); } };
  await assert.rejects(readFuseFile(watched, "/dir/file", { maxBytes: 5 }), code("EFBIG"));
  assert.equal(reads, 0);
  assert.equal(text(await readFuseFile(core, "/dir/file", { maxBytes: 6 })), "abcdef");
  const oversized: FuseFileSystem = { ...core, async read(_ino, _fh, _offset, size) { return new Uint8Array(size + 1); } };
  await assert.rejects(readFuseFile(oversized, "/dir/file"), code("EIO"));
  const reason = new Error("read failed");
  const failing: FuseFileSystem = { ...core, async read() { throw reason; } };
  await assert.rejects(readFuseFile(failing, "/dir/file"), error => error === reason);
  assert.deepEqual(usage(fs), before);
});

test("read accepts exact offsets beyond the numeric range and validates access", async () => {
  const fs = await fixture();
  const core = fs.fuse!;
  const entry = await resolveFusePath(core, "/dir/file");
  const fh = await core.open(entry.ino);
  assert.equal((await core.read(entry.ino, fh, 9007199254740993n, 1)).length, 0);
  await assert.rejects(core.read(entry.ino, fh, -1n, 1), code("EINVAL"));
  await assert.rejects(core.read(entry.ino, fh, 0n, -1), code("EINVAL"));
  const writer = await core.open(entry.ino, { access: "write" });
  await assert.rejects(core.read(entry.ino, writer, 0n, 1), code("EBADF"));
  await core.release(entry.ino, writer);
  await assert.rejects(core.read(core.root, fh, 0n, 1), code("EBADF"));
  await core.release(entry.ino, fh);
  await entry.forget();
});

test("confined memory views do not expose unconfined inode access", async () => {
  const fs = await fixture();
  const confined = await fs.confineExtraction(["/dir"]);
  assert.equal(confined.fuse, undefined);
});


test("explicit path budgets include every symlink expansion and preserve ledger usage", async () => {
  const fs = await fixture();
  await fs.symlink("dir/file", "/a");
  await fs.symlink("a", "/b");
  const core = fs.fuse!;
  const before = usage(fs);
  await assert.rejects(readFuseFile({ ...core, pathLimits: { maxPathBytes: 9 } }, "/a"), code("ENAMETOOLONG"));
  await assert.rejects(readFuseFile({ ...core, pathLimits: { maxPathComponents: 2 } }, "/a"), code("ENAMETOOLONG"));
  await assert.rejects(readFuseFile({ ...core, pathLimits: { maxPathComponents: 3 } }, "/b"), code("ENAMETOOLONG"));
  assert.equal(text(await readFuseFile({ ...core, pathLimits: { maxPathBytes: 10, maxPathComponents: 3 } }, "/a")), "abcdef");
  assert.deepEqual(usage(fs), before);
});

test("dot components require directory search permission", async () => {
  const fs = await fixture();
  await fs.mkdir("/locked", { mode: 0 });
  const core = fs.fuse!;
  const before = usage(fs);
  await assert.rejects(readFuseFile(core, "/locked/../dir/file"), code("EACCES"));
  await assert.rejects(resolveFusePath(core, "/locked/."), code("EACCES"));
  assert.deepEqual(usage(fs), before);
});

test("fractional timestamps retain nanosecond precision without rejecting valid nodes", async () => {
  const fs = await fixture();
  await fs.utimes("/dir/file", 1.25, -1.5);
  const entry = await resolveFusePath(fs.fuse!, "/dir/file");
  assert.equal(entry.attr.atimeNs, 1250000n);
  assert.equal(entry.attr.mtimeNs, -1500000n);
  await entry.forget();
});

test("a borrowed root remains alive and dotdot cannot escape it", async () => {
  const fs = await fixture();
  await fs.writeFile("/outside", bytes("private"));
  const core = fs.fuse!;
  const before = usage(fs);
  const root = await resolveFusePath(core, "/dir");
  await fs.rename("/dir", "/new");
  const file = await resolveFusePath(core, "file", { root: root.ino });
  assert.equal(file.attr.size, 6n);
  await file.forget();
  for (const path of ["../file", "../outside"])
    await assert.rejects(resolveFusePath(core, path, { root: root.ino }), code("EACCES"));
  assert.equal((await core.getattr(root.ino)).type, "directory");
  await root.forget();
  assert.deepEqual(usage(fs), before);
});


test("lookup consumes caller name bytes before returning and rejects dot components", async () => {
  const fs = await fixture();
  const core = fs.fuse!;
  const name = bytes("dir");
  const pending = core.lookup(core.root, name);
  name.fill(120);
  const entry = await pending;
  assert.equal(entry.attr.type, "directory");
  await core.forget(entry.ino, 1);
  for (const special of [".", ".."]) await assert.rejects(core.lookup(core.root, bytes(special)), code("EINVAL"));
});

test("subclasses and arbitrary proxies cannot inherit a bypass around their path policy", async () => {
  class PolicyView extends MemoryFileSystem {
    override async readFile(): Promise<Uint8Array> { throw new Error("denied"); }
  }
  assert.equal(new PolicyView().fuse, undefined);
  assert.equal(new Proxy(new MemoryFileSystem(), {}).fuse, undefined);
});

test.each(["readFile", "readStream", "openReadFile", "open", "stat", "lstat", "access", "realpath", "readdir", "readlink"] as const)("replaced %s policy cannot expose the memory core", async method => {
  const fs = await fixture();
  const retained = fs.fuse!;
  Object.defineProperty(fs, method, { value() { throw new Error("denied"); } });
  assert.equal(fs.fuse, undefined);
  await retained.destroy();
});

test("early stream return surfaces cleanup failure and still forgets lookups", async () => {
  const fs = await fixture();
  const core = fs.fuse!;
  const before = usage(fs);
  const reason = new Error("release failed");
  const failing = { ...core, async release(...args: Parameters<FuseFileSystem["release"]>) { await core.release(...args); throw reason; } };
  const stream = readFuseFileStream(failing, "/dir/file", { chunkSize: 1 });
  await stream.next();
  await assert.rejects(stream.return(undefined), error => error === reason);
  assert.deepEqual(usage(fs), before);
});

test("trailing slash and symlink dotdot require search permission", async () => {
  const fs = await fixture();
  await fs.mkdir("/locked", { mode: 0 });
  await fs.symlink("locked/../dir/file", "/link");
  await assert.rejects(resolveFusePath(fs.fuse!, "/locked/"), code("EACCES"));
  await assert.rejects(readFuseFile(fs.fuse!, "/link"), code("EACCES"));
});


test("reading a file reserves the remaining metadata unit and refunds it", async () => {
  const fs = new MemoryFileSystem({ maxMetadataUnits: 6 });
  await fs.mkdir("/d");
  await fs.writeFile("/d/f", bytes("full"));
  const before = usage(fs);
  assert.equal(before[1], 5);
  assert.equal(text(await readFuseFile(fs.fuse!, "/d/f")), "full");
  assert.deepEqual(usage(fs), before);
});

test("transient pins keep unlinked node storage counted until the final reference retires", async () => {
  const fs = new MemoryFileSystem({ maxMetadataUnits: 4 });
  await fs.writeFile("/f", bytes("pinned"));
  const core = fs.fuse!;
  const entry = await core.lookup(core.root, bytes("f"));
  const fh = await core.open(entry.ino);
  assert.equal(usage(fs)[1], 4);
  await fs.unlink("/f");
  assert.equal(usage(fs)[1], 3);
  await core.forget(entry.ino, 1);
  assert.equal(usage(fs)[1], 3);
  assert.equal(text(await core.read(entry.ino, fh, 0n, 10)), "pinned");
  await core.release(entry.ino, fh);
  assert.equal(usage(fs)[1], 1);
  await assert.rejects(core.release(entry.ino, fh), code("EBADF"));
  assert.equal(usage(fs)[1], 1);
  await fs.writeFile("/new", bytes("replacement"));
  assert.equal(usage(fs)[1], 3);
  assert.equal(text(await readFuseFile(core, "/new")), "replacement");
});

test("UTF8 BOM bytes are part of the filename, not decoder metadata", async () => {
  const fs = new MemoryFileSystem();
  await fs.writeFile("/\ufeffname", bytes("bom"));
  await fs.writeFile("/name", bytes("plain"));
  assert.equal(text(await readFuseFile(fs.fuse!, new BytePath(bytes("/\ufeffname")))), "bom");
  assert.equal(text(await readFuseFile(fs.fuse!, "/name")), "plain");
});


test("destroy retires native lookup and open pins once without resurrecting the core", async () => {
  const fs = new MemoryFileSystem();
  const baseline = usage(fs);
  await fs.mkdir("/dir");
  await fs.writeFile("/dir/file", bytes("pinned"));
  await fs.link("/dir/file", "/alias");
  await fs.symlink("dir/file", "/link");
  const core = fs.fuse!;
  const dir = await core.lookup(core.root, bytes("dir"));
  await core.opendir(dir.ino);
  const entry = await core.lookup(dir.ino, bytes("file"));
  const alias = await core.lookup(core.root, bytes("alias"));
  await core.lookup(core.root, bytes("link"));
  const fh = await core.open(entry.ino);
  await core.open(alias.ino);
  await fs.rm("/dir", { recursive: true });
  await fs.unlink("/alias");
  await fs.unlink("/link");
  assert.ok(usage(fs)[1] > baseline[1]);
  const closing = core.destroy();
  assert.equal(core.destroy(), closing);
  await closing;
  assert.equal(core.destroy(), closing);
  assert.deepEqual(usage(fs), baseline);
  assert.equal(fs.fuse, core);
  await assert.rejects(core.release(entry.ino, fh), code("EBADF"));
  await assert.rejects(core.forget(entry.ino, 1), code("EBADF"));
  assert.deepEqual(usage(fs), baseline);
  await fs.writeFile("/new", bytes("still owned by the filesystem"));
  assert.equal(text(await fs.readFile("/new")), "still owned by the filesystem");
  await assert.rejects(fs.fuse!.lookup(core.root, bytes("new")), code("EBADF"));
});

test("destroy closes every native admission immediately, including cancelled calls", async () => {
  const fs = await fixture();
  const core = fs.fuse!;
  const dir = await core.lookup(core.root, bytes("dir"));
  const entry = await core.lookup(dir.ino, bytes("file"));
  const fh = await core.open(entry.ino);
  const signal = AbortSignal.abort(new Error("cancelled"));
  const closing = core.destroy();
  for (const operation of [
    () => core.lookup(core.root, bytes("dir"), { signal }),
    () => core.forget(entry.ino, 1),
    () => core.access(entry.ino, 0, { signal }),
    () => core.getattr(entry.ino, undefined, { signal }),
    () => core.getattr(entry.ino, fh, { signal }),
    () => core.open(entry.ino, { signal }),
    () => core.read(entry.ino, fh, 0n, 1, { signal }),
    () => core.release(entry.ino, fh),
    () => core.readlink(entry.ino, { signal }),
  ]) await assert.rejects(operation(), code("EBADF"));
  await closing;
});

test("destroy only retires its own pins and leaves independently retained readers alive", async () => {
  const fs = new MemoryFileSystem();
  const baseline = usage(fs);
  await fs.writeFile("/file", bytes("independent"));
  const independent = await fs.openReadFile("/file");
  const core = fs.fuse!;
  const entry = await core.lookup(core.root, bytes("file"));
  await core.open(entry.ino);
  await fs.unlink("/file");
  await core.destroy();
  assert.equal(text(await independent.read(0, 20)), "independent");
  assert.ok(usage(fs)[1] > baseline[1]);
  await independent.close();
  assert.deepEqual(usage(fs), baseline);
});

test("memory operations admitted before destroy settle without borrowing retired storage", async () => {
  const fs = new MemoryFileSystem();
  const baseline = usage(fs);
  await fs.writeFile("/file", bytes("settled"));
  const core = fs.fuse!;
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino);
  await fs.unlink("/file");
  const reading = core.read(entry.ino, fh, 0n, 7);
  const closing = core.destroy();
  assert.equal(text(await reading), "settled");
  await closing;
  await fs.writeFile("/replacement", bytes("changed"));
  assert.equal(text(await reading), "settled");
  await fs.unlink("/replacement");
  assert.deepEqual(usage(fs), baseline);
});

test("destroy attempts every owned retirement and memoizes the first cleanup failure", async () => {
  const fs = new MemoryFileSystem();
  const baseline = usage(fs);
  await fs.writeFile("/a", bytes("one"));
  await fs.writeFile("/b", bytes("two"));
  const core = fs.fuse!;
  await core.lookup(core.root, bytes("a"));
  await core.lookup(core.root, bytes("b"));
  await fs.unlink("/a");
  await fs.unlink("/b");
  const retire = Reflect.get(fs, "releaseNode");
  const reason = new Error("first retirement failure");
  let files = 0;
  Reflect.set(fs, "releaseNode", function(node: { type: string }) {
    Reflect.apply(retire, fs, [node]);
    if (node.type === "file" && ++files === 1) throw reason;
  });
  try {
    const closing = core.destroy();
    assert.equal(core.destroy(), closing);
    await assert.rejects(closing, error => error === reason);
    assert.equal(files, 2);
    assert.deepEqual(usage(fs), baseline);
    assert.equal(core.destroy(), closing);
    await assert.rejects(core.destroy(), error => error === reason);
    assert.equal(files, 2);
    await assert.rejects(core.getattr(core.root), code("EBADF"));
  } finally { Reflect.deleteProperty(fs, "releaseNode"); }
});

test("runtime preserves a primary read failure if the owning core is destroyed", async () => {
  const fs = await fixture();
  const core = fs.fuse!;
  const reason = new Error("primary read failure");
  const failing: FuseFileSystem = { ...core, async read() { await core.destroy(); throw reason; } };
  await assert.rejects(readFuseFile(failing, "/dir/file"), error => error === reason);
});

test("an anonymous file can be published once without resurrecting removed files", async () => {
  const core = new MemoryFileSystem().fuse!;
  const file = await core.createAnonymous!(core.root, 0o600);
  await core.write!(file.ino, file.fh, 0n, bytes("ready"));
  const linked = await core.link!(file.ino, core.root, bytes("published"));
  await core.forget(linked.ino, 1);
  assert.equal(text(await readFuseFile(core, "/published")), "ready");
  await core.unlink!(core.root, bytes("published"));
  await assert.rejects(core.link!(file.ino, core.root, bytes("resurrected")), { code: "ENOENT" });
  await core.release(file.ino, file.fh);
  await core.forget(file.ino, 1);
  await core.destroy();
});
