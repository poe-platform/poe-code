import assert from "node:assert/strict";
import test from "node:test";
import { ACCESS_MODES, collectBytes, FsError, type ByteSource, type FsOptions } from "../../../src/contracts/index.js";
import { accessFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, readlinkFusePath, realpathFusePath,
  statFusePath, symlinkFusePath, writeFuseFile, type FuseCreateOptions, type FuseFileHandle, type FuseFileSystem,
} from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

const bytes = Uint8Array.of(0, 255, 42);
const name = Buffer.from("file"), destination = Buffer.from("destination");
const inaccessibleHandle = {} as FuseFileHandle;
const neverRead: ByteSource = {
  [Symbol.asyncIterator]() { assert.fail("denied publication must not acquire the iterator"); },
};

async function populated() {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(0, 255, 42, 128), { mode: 0o755 });
  await mkdirFusePath(fs, "/directory");
  await symlinkFusePath(fs, "../file", "/directory/link");
  return fs;
}
function fsError(code: string) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof FsError);
    assert.equal(error.name, "FsError");
    assert.equal(error.code, code);
    assert.ok(Number.isInteger(error.errno) && error.errno < 0);
    assert.ok(error.message.startsWith(code + ":"));
    return true;
  };
}

const mutations = {
  write: (fs, options) => fs.write!(fs.root, inaccessibleHandle, 0n, bytes, options),
  append: (fs, options) => fs.append!(fs.root, inaccessibleHandle, bytes, options),
  publish: (fs, options) => fs.publish!(fs.root, name, neverRead, { expected: null, ...options }),
  mkdir: (fs, options) => fs.mkdir!(fs.root, name, undefined, options),
  removeRecursive: (fs, options) => fs.removeRecursive!(fs.root, name, options),
  unlink: (fs, options) => fs.unlink!(fs.root, name, options),
  rmdir: (fs, options) => fs.rmdir!(fs.root, name, options),
  rename: (fs, options) => fs.rename!(fs.root, name, fs.root, destination, options),
  createAnonymous: (fs, options) => fs.createAnonymous!(fs.root, 0o600, options),
  symlink: (fs, options) => fs.symlink!(fs.root, destination, name, options),
  link: (fs, options) => fs.link!(fs.root, fs.root, destination, options),
  chmod: (fs, options) => fs.setattr!(fs.root, { mode: 0o777 }, undefined, options),
  utimes: (fs, options) => fs.setattr!(fs.root, { atimeNs: 1n, mtimeNs: 2n }, undefined, options),
  truncate: (fs, options) => fs.setattr!(fs.root, { size: 0n }, undefined, options),
} satisfies Record<string, (fs: FuseFileSystem, options: FsOptions) => Promise<unknown>>;

test("synchronous readonly factories compose over the same retained data", async () => {
  const storage = await populated();
  const inner = createReadOnlyFuseFileSystem(storage), outer = createReadOnlyFuseFileSystem(inner);
  assert.deepEqual(await readFuseFile(outer, "/directory/../file"), Uint8Array.of(0, 255, 42, 128));
  await assert.rejects(writeFuseFile(outer, "/file", bytes), fsError("EROFS"));
  await outer.destroy();
  assert.deepEqual(await readFuseFile(inner, "/file"), Uint8Array.of(0, 255, 42, 128));
});

for (const optional of [false, true]) {
  for (const [operation, invoke] of Object.entries(mutations)) {
    test(`${operation} rejects without delegation; optional methods ${optional ? "present" : "absent"}`, async () => {
      const storage = await populated();
      let calls = 0;
      for (const method of ["create", "createAnonymous", "write", "append", "publish", "mkdir", "unlink", "removeRecursive",
        "rmdir", "rename", "symlink", "link", "setattr"] as const) {
        if (optional) storage[method] = async () => { calls++; throw new Error("unexpected backing mutation"); };
        else delete storage[method];
      }
      const fs = createReadOnlyFuseFileSystem(storage);
      for (const options of [{}, { signal: AbortSignal.abort(new Error("already canceled")) }]) {
        const result = invoke(fs, options);
        assert.ok(result instanceof Promise);
        await assert.rejects(result, fsError("EROFS"));
      }
      assert.equal(calls, 0);
      assert.deepEqual(await readFuseFile(storage, "/file"), Uint8Array.of(0, 255, 42, 128));
    });
  }
}

for (const flag of [undefined, "w", "wx", "a", "ax", "r", "r+", "w+", "a+", "as", "", "invalid", 0, 1, 2, 64, null]) {
  test(`create denies adversarial flag ${JSON.stringify(flag)}`, async () => {
    const fs = createReadOnlyFuseFileSystem(createMemoryFuseFileSystem());
    await assert.rejects(fs.create!(fs.root, name, { flag } as FuseCreateOptions), fsError("EROFS"));
    await assert.rejects(fs.publish!(fs.root, name, neverRead, { expected: null }), fsError("EROFS"));
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}

test("mutation policy ignores poisoned options, source getters, and optional delegate getters", async () => {
  const storage = createMemoryFuseFileSystem(), fs = createReadOnlyFuseFileSystem(storage);
  const options = new Proxy({}, { get() { assert.fail("mutation options must not be inspected"); } });
  for (const invoke of Object.values(mutations)) await assert.rejects(invoke(fs, options), fsError("EROFS"));
  const source = new Proxy({} as ByteSource, { get() { assert.fail("source must not be inspected"); } });
  Object.defineProperty(storage, "publish", { get() { assert.fail("delegate writer must not be inspected"); } });
  await assert.rejects(fs.publish!(fs.root, name, source, options as { expected: null }), fsError("EROFS"));
});

test("denied publication never starts or closes an async generator", async () => {
  const fs = createReadOnlyFuseFileSystem(createMemoryFuseFileSystem());
  let started = 0, closed = 0;
  async function* source(): ByteSource { started++; try { yield bytes; } finally { closed++; } }
  const iterable = source();
  await assert.rejects(fs.publish!(fs.root, name, iterable, { expected: null }), fsError("EROFS"));
  assert.equal(started, 0); assert.equal(closed, 0);
  assert.deepEqual(await collectBytes(iterable, { maxBytes: 3 }), bytes);
  assert.equal(started, 1); assert.equal(closed, 1);
});

test("empty writes, invalid names, and same-name renames remain denied", async () => {
  const fs = createReadOnlyFuseFileSystem(createMemoryFuseFileSystem());
  for (const input of ["", "missing", "\0", "/", "../../escape"]) {
    const invalid = Buffer.from(input);
    await assert.rejects(fs.create!(fs.root, invalid, { flag: "w" }), fsError("EROFS"));
    await assert.rejects(fs.append!(fs.root, inaccessibleHandle, new Uint8Array()), fsError("EROFS"));
    await assert.rejects(fs.rename!(fs.root, invalid, fs.root, invalid), fsError("EROFS"));
    await assert.rejects(fs.setattr!(fs.root, { size: 0n }), fsError("EROFS"));
  }
});

test("reads preserve the resolved path, options, limits, receiver, and results", async () => {
  const storage = await populated(), read = storage.read.bind(storage);
  const signal = new AbortController().signal;
  const reads: bigint[] = [];
  storage.read = function(ino, fh, offset, size, options) {
    assert.equal(this, storage); assert.ok(options?.signal); reads.push(offset);
    return read(ino, fh, offset, size, options);
  };
  const fs = createReadOnlyFuseFileSystem(storage), path = "/directory/../file";
  assert.deepEqual(await readFuseFile(fs, path, { signal, maxBytes: 4 }), Uint8Array.of(0, 255, 42, 128));
  await assert.rejects(readFuseFile(fs, path, { signal, maxBytes: 3 }), fsError("EFBIG"));
  assert.ok(reads.includes(0n));
  assert.equal((await statFusePath(fs, path)).type, "file");
  assert.equal((await statFusePath(fs, "/directory/link", { followFinal: false })).type, "symlink");
  assert.equal(await realpathFusePath(fs, "/directory/link"), "/file");
  assert.equal(await readlinkFusePath(fs, "/directory/link"), "../file");
  assert.deepEqual((await readFuseDirectory(fs, "/directory")).map(entry => Buffer.from(entry.name).toString()), ["link"]);
});

test("whole-file reads own Buffer subviews independently", async () => {
  const storage = await populated(), memory = Buffer.from([1, 2, 3, 4]).subarray(1, 3);
  storage.read = async (_ino, _fh, offset) => offset === 0n ? memory : new Uint8Array();
  const fs = createReadOnlyFuseFileSystem(storage);
  const first = await readFuseFile(fs, "/file"), second = await readFuseFile(fs, "/file");
  assert.equal(Buffer.isBuffer(first), false);
  assert.deepEqual(first, Uint8Array.of(2, 3));
  first.fill(99); memory.fill(11);
  assert.deepEqual(second, Uint8Array.of(2, 3)); assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(11, 11));
});

test("metadata and directory entry snapshots cannot mutate backing storage", async () => {
  const storage = await populated(), fs = createReadOnlyFuseFileSystem(storage);
  const attr = await statFusePath(fs, "/file");
  Reflect.set(attr, "mode", 0);
  const entries = await readFuseDirectory(fs, "/directory");
  entries[0]!.name.fill(0); entries.pop();
  assert.equal((await statFusePath(storage, "/file")).mode, 0o100755);
  assert.equal(Buffer.from((await readFuseDirectory(storage, "/directory"))[0]!.name).toString(), "link");
});

for (const mask of [0, 1, 4, 5]) {
  test(`access mode ${mask} delegates unchanged`, async () => {
    const storage = createMemoryFuseFileSystem(), calls: number[] = [];
    storage.access = async function(ino, received, options) {
      assert.equal(this, storage); assert.equal(ino, storage.root); assert.ok(options?.signal); calls.push(received);
    };
    const fs = createReadOnlyFuseFileSystem(storage);
    await fs.access(fs.root, mask, { signal: new AbortController().signal });
    assert.deepEqual(calls, [mask]);
  });
}

test("access admits F_OK and denies every W_OK combination before delegation", async () => {
  const storage = createMemoryFuseFileSystem(), calls: number[] = [];
  storage.access = async (_ino, mask) => { calls.push(mask); };
  const fs = createReadOnlyFuseFileSystem(storage);
  await fs.access(fs.root, ACCESS_MODES.F_OK);
  for (const mask of [2, 3, 6, 7]) {
    for (const options of [{}, { signal: AbortSignal.abort("canceled") }]) await assert.rejects(fs.access(fs.root, mask, options), fsError("EROFS"));
  }
  for (const mask of [-1, 8, 0.5, NaN, Infinity, 2 ** 32]) await assert.rejects(fs.access(fs.root, mask), fsError("EINVAL"));
  assert.deepEqual(calls, [0]);
});

function readers(fs: FuseFileSystem, options: FsOptions = {}) {
  return [
    () => readFuseFile(fs, "/file", options), () => statFusePath(fs, "/file", options),
    () => statFusePath(fs, "/file", { ...options, followFinal: false }), () => readFuseDirectory(fs, "/directory", options),
    () => realpathFusePath(fs, "/file", options), () => readlinkFusePath(fs, "/directory/link", options),
    () => accessFusePath(fs, "/file", 4, options), () => collectBytes(readFuseFileStream(fs, "/file", options), { maxBytes: 16 }),
  ];
}
test("underlying read errors and arbitrary abort reasons retain their identity", async () => {
  const storage = await populated(), fs = createReadOnlyFuseFileSystem(storage);
  for (const reason of [new FsError("ENOENT", { syscall: "delegate", path: "/other" }), new Error("transport"), "canceled"]) {
    storage.lookup = async () => { throw reason; };
    for (const invoke of readers(fs)) await assert.rejects(invoke(), error => error === reason);
  }
});

test("pre-aborted reads preserve cancellation without acquiring a lookup or stream", async () => {
  const storage = await populated(), fs = createReadOnlyFuseFileSystem(storage);
  storage.lookup = async () => assert.fail("pre-aborted lookup");
  const reason = new Error("delegate cancellation");
  for (const invoke of readers(fs, { signal: AbortSignal.abort(reason) })) await assert.rejects(invoke(), error => error === reason);
});

test("optional read observations are absent when the backing omits them", async () => {
  const storage = await populated();
  delete storage.getxattr; delete storage.listxattr;
  const fs = createReadOnlyFuseFileSystem(storage);
  assert.equal(fs.getxattr, undefined); assert.equal(fs.listxattr, undefined);
  assert.equal(await readlinkFusePath(fs, "/directory/link"), "../file");
});

test("stream construction is lazy and positioned reads own their yielded bytes", async () => {
  const storage = await populated(), reused = Buffer.from([1, 2]), calls: bigint[] = [];
  let closed = 0;
  const release = storage.release.bind(storage);
  storage.read = async (_ino, _fh, offset) => { calls.push(offset); return reused; };
  storage.release = async (...args) => { closed++; return release(...args); };
  const fs = createReadOnlyFuseFileSystem(storage);
  const it = readFuseFileStream(fs, "/file", { start: 0, endExclusive: 4, chunkSize: 2 });
  assert.deepEqual(calls, []); const first = await it.next(); assert.ok(!first.done); first.value.fill(17); reused.fill(3);
  const second = await it.next(); assert.ok(!second.done);
  assert.deepEqual(first.value, Uint8Array.of(17, 17)); assert.deepEqual(second.value, Uint8Array.of(3, 3));
  assert.deepEqual(calls, [0n, 2n]); await it.return(undefined); assert.equal(closed, 1);
});

test("stream return and cancellation release the backing exactly once", async () => {
  const storage = await populated(), release = storage.release.bind(storage);
  let closed = 0; storage.release = async (...args) => { closed++; return release(...args); };
  const fs = createReadOnlyFuseFileSystem(storage);
  for await (const chunk of readFuseFileStream(fs, "/file", { chunkSize: 2 })) { assert.equal(chunk.length, 2); break; }
  const controller = new AbortController(), reason = new Error("mid-stream cancellation");
  const iterator = readFuseFileStream(fs, "/file", { signal: controller.signal, chunkSize: 2 });
  await iterator.next(); controller.abort(reason);
  await assert.rejects(iterator.next(), error => error === reason); assert.equal(closed, 2);
});

test("a synchronous provider failure reaches the stream consumer on next()", async () => {
  const storage = await populated(), failure = new FsError("ENOTSUP", { syscall: "read" });
  storage.read = () => { throw failure; };
  const fs = createReadOnlyFuseFileSystem(storage);
  await assert.rejects(readFuseFileStream(fs, "/file").next(), error => error === failure);
});

for (const getxattr of [false, true]) {
  for (const listxattr of [false, true]) {
    for (const permissions of [undefined, false, true]) {
      test(`optional read observations: get=${getxattr}, list=${listxattr}, permissions=${permissions}`, async () => {
        const storage = createMemoryFuseFileSystem(), getattr = storage.getattr.bind(storage);
        storage.getattr = async (...args) => { const stat = { ...await getattr(...args) }; delete stat.permissions;
          return permissions === undefined ? stat : { ...stat, permissions }; };
        if (getxattr) storage.getxattr = async () => Uint8Array.of(8); else delete storage.getxattr;
        if (listxattr) storage.listxattr = async () => ["user.key"]; else delete storage.listxattr;
        const fs = createReadOnlyFuseFileSystem(storage);
        assert.equal((await fs.getattr(fs.root)).permissions, permissions);
        if (getxattr) assert.deepEqual(await fs.getxattr!(fs.root, "user.key"), Uint8Array.of(8)); else assert.equal(fs.getxattr, undefined);
        if (listxattr) assert.deepEqual(await fs.listxattr!(fs.root), ["user.key"]); else assert.equal(fs.listxattr, undefined);
      });
    }
  }
}

test("readonly admission is detached and conservative for every mutating capability", async () => {
  const storage = await populated(), fs = createReadOnlyFuseFileSystem(storage);
  const keys = ["conditionalRemoval", "treeRemoval", "recursiveRemoval", "snapshotRmdir", "treeCleanup", "anonymousFiles", "atomicPublication", "preserveIdentityPublication"] as const;
  const first = await fs.getattr(fs.root);
  for (const field of keys) { assert.equal(first[field], false); Reflect.set(first, field, true); }
  const next = await fs.getattr(fs.root);
  for (const field of keys) assert.equal(next[field], false);
  await assert.rejects(fs.publish!(fs.root, name, neverRead, { expected: null }), fsError("EROFS"));
});

test("unknown extensions are private and mutable open flags cannot reach the provider", async () => {
  const storage = await populated(), fs = createReadOnlyFuseFileSystem(storage);
  Object.assign(storage, { nativeExec() { assert.fail("unexpected native exec"); } });
  storage.open = async () => { assert.fail("unexpected mutable open"); };
  for (const key of ["filesystem", "delegate", "inner", "nativeExec", "exec", "writeTextFile", "removeEntryConditional"]) assert.equal(Reflect.get(fs, key), undefined);
  for (const access of ["write", "readwrite"] as const) await assert.rejects(fs.open(fs.root, { access }), fsError("EROFS"));
  for (const options of [{ truncate: true }, { append: true }, { creation: "ifMissing" }, { creation: "exclusive" }]) {
    await assert.rejects(fs.open(fs.root, { access: "read", ...options }), fsError("EROFS"));
  }
});
