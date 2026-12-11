import assert from "node:assert/strict";
import test from "node:test";
import {
  createMountFuseFileSystem, readFuseDirectory, readFuseFile, readFuseFileStream, renameFusePath,
  resolveFusePath, statFusePath, writeFuseFile, type FuseFileSystem,
} from "@poe-code/safe-fs/runtime-core";
import { copyCheckedSource } from "../../../src/commands/copy-source.js";
import { collectBytes, FsError, toByteSource } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";

function mounted(root: FuseFileSystem, disk: FuseFileSystem) {
  return createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/disk", core: disk, readOnly: false },
  ]);
}

async function copy(fs: FuseFileSystem, source: string, target: string, exclusive = false, signal = new AbortController().signal) {
  const expected = await resolveFusePath(fs, source, { signal });
  try {
    await copyCheckedSource({
      fs, command: "cp", args: [source, target], cwd: "/", env: {}, signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    }, source, target, expected, exclusive);
  } finally { await expected.forget(); }
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(complete => { resolve = complete; });
  return { promise, resolve };
}

for (const length of [0, 4099, 131073]) {
  for (const reverse of [false, true]) {
    test(`cross-mount streamed copy: ${length} bytes, reverse=${reverse}`, async () => {
      const origin = createMemoryFuseFileSystem(), target = createMemoryFuseFileSystem();
      const bytes = Uint8Array.from({ length }, (unused, index) => index % 256);
      await writeFuseFile(origin, "/source", bytes);
      const sizes: number[] = [];
      const read = origin.read.bind(origin);
      origin.read = async (...args) => { sizes.push(args[3]); return read(...args); };
      const mount = reverse ? mounted(target, origin) : mounted(origin, target);
      const source = reverse ? "/disk/source" : "/source";
      const destination = reverse ? "/copy" : "/disk/copy";
      await copy(mount, source, destination, true);
      assert.ok(sizes.length >= Math.ceil(length / 65536) + 1);
      assert.ok(sizes.every(size => size <= 65536));
      assert.deepEqual(await readFuseFile(target, "/copy"), bytes);
      assert.deepEqual(await readFuseFile(origin, "/source"), bytes);
      await assert.rejects(copy(mount, source, destination, true), { code: "EEXIST" });
      await assert.rejects(renameFusePath(mount, source, destination), { code: "EXDEV" });
    });
  }
}

test("mounted stream opens carry cancellation and preserve unspecified creation mode", async () => {
  const root = createMemoryFuseFileSystem(), disk = createMemoryFuseFileSystem();
  const controller = new AbortController();
  await writeFuseFile(root, "/source", Uint8Array.of(0, 255));
  const open = root.open.bind(root), create = disk.create!.bind(disk);
  let opened = 0, created = 0;
  root.open = async (ino, options) => {
    opened++; assert.ok(options?.signal); assert.equal(options.signal.aborted, false);
    return open(ino, options);
  };
  disk.create = async (parent, name, options) => {
    created++; assert.equal(options.mode, undefined); assert.ok(options.signal);
    return create(parent, name, options);
  };
  await copy(mounted(root, disk), "/source", "/disk/copy", true, controller.signal);
  assert.equal(opened, 1); assert.equal(created, 1);
  assert.deepEqual(await readFuseFile(disk, "/copy"), Uint8Array.of(0, 255));
});

for (const existing of [false, true]) for (const cancel of [false, true]) {
  test(`cross-mount source admission preserves destination: existing=${existing}, cancel=${cancel}`, async () => {
    const root = createMemoryFuseFileSystem(), disk = createMemoryFuseFileSystem();
    const original = Uint8Array.of(7, 0, 255);
    await writeFuseFile(root, "/source", Uint8Array.of(1));
    if (existing) await writeFuseFile(disk, "/copy", original);
    const controller = new AbortController(), reason = new FsError("ENOTSUP");
    let opens = 0, writes = 0;
    root.open = async () => { opens++; if (cancel) controller.abort(reason); throw reason; };
    disk.write = async () => { writes++; assert.fail("destination must remain untouched"); };
    await assert.rejects(copy(mounted(root, disk), "/source", "/disk/copy", !existing, controller.signal), error => error === reason);
    assert.equal(opens, 1); assert.equal(writes, 0);
    if (existing) assert.deepEqual(await readFuseFile(disk, "/copy"), original);
    else await assert.rejects(statFusePath(disk, "/copy"), { code: "ENOENT" });
    assert.deepEqual((await readFuseDirectory(disk, "/")).map(entry => new TextDecoder().decode(entry.name)), existing ? ["copy"] : []);
  });
}

test("cross-mount empty source replaces existing content after admission", async () => {
  const root = createMemoryFuseFileSystem(), disk = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/source", new Uint8Array());
  await writeFuseFile(disk, "/copy", Uint8Array.of(7, 0, 255));
  await copy(mounted(root, disk), "/source", "/disk/copy");
  assert.deepEqual(await readFuseFile(disk, "/copy"), new Uint8Array());
});

for (const failing of ["reader", "writer"] as const) {
  test(`cross-mount ${failing} error preserves the transferred prefix and releases the reader once`, async () => {
    const root = createMemoryFuseFileSystem(), disk = createMemoryFuseFileSystem();
    const original = Uint8Array.of(0, 255), reason = new FsError(failing === "reader" ? "EIO" : "ENOSPC");
    await writeFuseFile(root, "/source", original);
    await writeFuseFile(disk, "/copy", Uint8Array.of(7));
    const read = root.read.bind(root), write = disk.write!.bind(disk), release = root.release.bind(root);
    let releases = 0;
    root.read = async (ino, fh, offset, length, options) => {
      if (failing === "reader" && offset === 1n) throw reason;
      return read(ino, fh, offset, Math.min(length, 1), options);
    };
    disk.write = async (...args) => {
      if (failing === "writer" && args[2] === 1n) throw reason;
      return write(...args);
    };
    root.release = async (...args) => { releases++; await release(...args); };
    await assert.rejects(copy(mounted(root, disk), "/source", "/disk/copy"), err => err === reason);
    assert.equal(releases, 1);
    assert.deepEqual(await readFuseFile(disk, "/copy"), original.slice(0, 1));
    root.read = read;
    assert.deepEqual(await readFuseFile(root, "/source"), original);
  });
}

test("selected unsupported streams fail before consuming input", async () => {
  const root = createMemoryFuseFileSystem(), limited = createMemoryFuseFileSystem();
  await writeFuseFile(limited, "/file", Uint8Array.of(1));
  const open = limited.open.bind(limited), openSnapshot = limited.openSnapshot!.bind(limited);
  limited.open = async () => { throw new FsError("ENOTSUP"); };
  limited.openSnapshot = async () => { throw new FsError("ENOTSUP"); };
  delete limited.write;
  const mount = mounted(root, limited);
  await writeFuseFile(mount, "/valid", Uint8Array.of(0, 255));
  assert.deepEqual(await collectBytes(readFuseFileStream(mount, "/valid"), { maxBytes: 2 }), Uint8Array.of(0, 255));
  await assert.rejects(collectBytes(readFuseFileStream(mount, "/disk/file"), { maxBytes: 2 }), { code: "ENOTSUP" });
  let acquired = false;
  const input = (async function* () { acquired = true; yield Uint8Array.of(9); })();
  await assert.rejects(writeFuseFile(mount, "/disk/file", input), { code: "ENOTSUP" });
  assert.equal(acquired, false);
  limited.open = open;
  limited.openSnapshot = openSnapshot;
  assert.deepEqual(await readFuseFile(limited, "/file"), Uint8Array.of(1));
});

test("cancelling a blocked read propagates to the provider and releases the handle", { timeout: 2000 }, async () => {
  const root = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/file", Uint8Array.of(1));
  const started = deferred(), controller = new AbortController(), reason = new Error("cancel reader");
  let releases = 0;
  root.read = async (_ino, _fh, _offset, _size, options) => {
    const signal = options!.signal!;
    started.resolve();
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  };
  const release = root.release.bind(root);
  root.release = async (...args) => { releases++; await release(...args); };
  const iterator = readFuseFileStream(mounted(root, createMemoryFuseFileSystem()), "/file", { signal: controller.signal })[Symbol.asyncIterator]();
  const reading = iterator.next();
  await started.promise;
  controller.abort(reason);
  await assert.rejects(reading, error => error === reason);
  assert.equal(releases, 1);
});

const copyReasons: readonly unknown[] = [undefined, null, false, 0, "", NaN, new FsError("ENOSPC"), { writer: true }];
for (const primary of [false, true]) for (const [index, reason] of copyReasons.entries()) {
  test(`mount waits for retained-reader cleanup and preserves rejection ${index}, primary=${primary}`, { timeout: 2000 }, async () => {
    const root = createMemoryFuseFileSystem(), disk = createMemoryFuseFileSystem();
    const bytes = Uint8Array.of(1);
    await writeFuseFile(root, "/source", bytes);
    const entered = deferred(), finish = deferred();
    const release = root.release.bind(root), write = disk.write!.bind(disk);
    let releases = 0, settled = false;
    root.release = async (...args) => {
      await release(...args);
      releases++; entered.resolve(); await finish.promise;
      throw primary ? copyReasons[(index + 1) % copyReasons.length] : reason;
    };
    disk.write = async (...args) => { const count = await write(...args); if (primary) throw reason; return count; };
    const operation = copy(mounted(root, disk), "/source", "/disk/copy", true);
    const checked = operation.then(() => assert.fail("copy must reject"), error => assert.ok(Object.is(error, reason))).finally(() => { settled = true; });
    try {
      await entered.promise; assert.equal(releases, 1); assert.equal(settled, false);
    } finally { finish.resolve(); }
    await checked;
    assert.equal(releases, 1);
    assert.deepEqual(await readFuseFile(disk, "/copy"), bytes);
  });
}

for (const primary of [false, true]) for (const rejectCleanup of [false, true]) {
  test(`late cancellation during reader release, primary=${primary}, cleanup failure=${rejectCleanup}`, { timeout: 2000 }, async () => {
    const root = createMemoryFuseFileSystem(), disk = createMemoryFuseFileSystem();
    await writeFuseFile(root, "/source", Uint8Array.of(1));
    const entered = deferred(), finish = deferred(), controller = new AbortController();
    const release = root.release.bind(root), write = disk.write!.bind(disk);
    const cleanupError = new Error("reader cleanup");
    let releases = 0;
    root.release = async (...args) => {
      await release(...args); releases++; entered.resolve(); await finish.promise;
      if (rejectCleanup) throw cleanupError;
    };
    disk.write = async (...args) => { const count = await write(...args); if (primary) throw 0; return count; };
    const operation = copy(mounted(root, disk), "/source", "/disk/copy", true, controller.signal);
    await entered.promise;
    controller.abort(false);
    finish.resolve();
    if (primary || rejectCleanup) await operation.then(() => assert.fail("copy must reject"), error => assert.ok(Object.is(error, primary ? 0 : cleanupError)));
    else await operation;
    assert.equal(releases, 1);
    assert.deepEqual(await readFuseFile(disk, "/copy"), Uint8Array.of(1));
  });
}
