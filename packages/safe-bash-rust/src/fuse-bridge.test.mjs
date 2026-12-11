import assert from "node:assert/strict";
import test from "node:test";
import { FsError, createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { createDeviceFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createFuseFileSystem } from "./fuse-bridge.js";
import { createFuseImports, fuseDriver, nativeRequest } from "./fuse-driver.js";
import { bindExternalFs } from "./fuse-host.js";
import { guestSource } from "./fuse-sources.js";
import { fuseReferences } from "./fuse-refs.js";
import { Reader, Writer, decodeResult, encodeRequest } from "./fuse-wire.js";
import { adapterBytes, createSuspendingCallback } from "./stream-adapter.js";

test("the JSPI host binding preserves optional symlink publication admission", {
  skip: typeof WebAssembly.Suspending !== "function",
}, async () => {
  const adapter = new WebAssembly.Module(adapterBytes);
  for (const available of [false, true]) {
    for (const providedDevices of [false, true]) {
      const backing = createMemoryFuseFileSystem();
      if (!available) backing.publishSymlink = undefined;
      let capability;
      const exports = {
        memory: new WebAssembly.Memory({ initial: 1 }),
        __indirect_function_table: new WebAssembly.Table({ initial: 0, element: "anyfunc" }),
        __stack_pointer: new WebAssembly.Global({ value: "i32", mutable: true }, 256),
        safe_bash_bind_fs(_id, _slot, _scope, _root, _sync, _bytes, _components, symlinkPublication) {
          capability = symlinkPublication;
          return 0;
        },
      };
      const host = createFuseImports((read, resume) => createSuspendingCallback(adapter, read, resume));
      host.attach(exports);
      const close = bindExternalFs({ exports, sessionId: 1 }, backing, {}, [], providedDevices);
      try {
        assert.equal(capability, Number(available));
      } finally {
        await close();
      }
    }
  }
});

test("the JSPI host binding preserves retained I/O and settles demand-driven publication", {
  skip: typeof WebAssembly.Suspending !== "function",
}, async () => {
  const backing = createMemoryFuseFileSystem();
  const ranges = [];
  backing.openReadRange = async (ino, start, end, options) => {
    ranges.push([start, end]);
    return backing.openSnapshot(ino, options);
  };
  await mkdirFusePath(backing, "/dev", {});
  await writeFuseFile(backing, "/dev/null", Uint8Array.of(1));
  await writeFuseFile(backing, "/dev/zero", Uint8Array.of(2));
  const sourceName = Uint8Array.of(255), destinationName = Uint8Array.of(254);
  let confirmations = 0;
  const linkName = new TextEncoder().encode("alias");
  const link = await backing.symlink(backing.root, linkName, new TextEncoder().encode("dev/zero"));
  backing.confirmFollow = async proof => {
    assert.equal(proof.root, backing.root);
    assert.equal(proof.link.parent, backing.root);
    assert.equal(proof.link.ino, link.ino);
    assert.deepEqual(proof.link.name, linkName);
    assert.equal(new TextDecoder().decode(proof.canonical), "/dev/zero");
    confirmations++;
  };
  let admissions = 0;
  backing.checkLink = async (sourceParent, source, destinationParent, destination) => {
    assert.equal(sourceParent, backing.root);
    assert.equal(destinationParent, backing.root);
    assert.deepEqual(source, sourceName);
    assert.deepEqual(destination, destinationName);
    admissions++;
  };
  const memory = new WebAssembly.Memory({ initial: 4 });
  const table = new WebAssembly.Table({ initial: 0, element: "anyfunc" });
  const adapter = new WebAssembly.Module(adapterBytes);
  const host = createFuseImports((read, resume) => createSuspendingCallback(adapter, read, resume));
  let next = 512, call, root, limits;
  const alloc = size => { const ptr = next; next += size; return ptr; };
  const exports = {
    memory, __indirect_function_table: table, __stack_pointer: new WebAssembly.Global({ value: "i32", mutable: true }, 256),
    safe_bash_alloc: alloc,
    safe_bash_bind_fs(_id, slot, scope, id, _sync, bytes, components) {
      call = WebAssembly.promising(table.get(slot));
      const r = new Writer(), l = new Writer();
      r.u64(scope); r.u64(id); root = r.finish();
      l.u32(bytes); l.u32(components); limits = l.finish();
      return 0;
    },
  };
  host.attach(exports);
  const close = bindExternalFs({ exports, sessionId: 1 }, backing, {}, [], false);
  const called = [];
  const request = async bytes => {
    const op = new Reader(bytes).string();
    called.push(op);
    if (op === "root") return root;
    if (op === "pathLimits") return limits;
    const body = alloc(bytes.byteLength), frame = alloc(32), reply = alloc(8);
    new Uint8Array(memory.buffer, body, bytes.byteLength).set(bytes);
    const data = new DataView(memory.buffer);
    data.setUint32(frame + 16, body, true); data.setUint32(frame + 20, bytes.byteLength, true);
    const status = await call(frame, reply, 0);
    const output = new DataView(memory.buffer);
    const result = new Uint8Array(memory.buffer, output.getUint32(reply, true), output.getUint32(reply + 4, true)).slice();
    if (status < 0) {
      const message = new TextDecoder().decode(result);
      throw new FsError(message.split(":", 1)[0], { message });
    }
    return result;
  };
  const fs = await createFuseFileSystem(request, (source, signal) => {
    const producer = guestSource(source, signal);
    return { id: 1, retire: producer.close };
  });
  try {
    let opened = 0;
    const source = { [Symbol.asyncIterator]() { opened++; throw new Error("unexpected source acquisition"); } };
    await assert.rejects(fs.publish(fs.root, sourceName, source, {
      expected: null, preserveIdentity: true,
      backup: { parent: fs.root, name: destinationName, expected: null, rename: true },
    }), error => error.code === "EINVAL");
    assert.equal(opened, 0);
    assert.ok(!called.includes("publish"));
    await fs.checkLink(fs.root, sourceName, fs.root, destinationName);
    assert.equal(admissions, 1);
    assert.deepEqual(await readFuseFile(fs, "/alias"), Uint8Array.of(2));
    assert.equal(confirmations, 1);
    assert.ok(called.includes("confirmFollow"));
    await backing.forget(link.ino, 1);
    assert.equal((await statFusePath(fs, "/dev/null")).type, "character");
    assert.deepEqual(await readFuseFile(fs, "/dev/zero"), Uint8Array.of(2));
    await writeFuseFile(fs, "/dev/sibling", Uint8Array.of(3));
    assert.deepEqual(await readFuseFile(backing, "/dev/sibling"), Uint8Array.of(3));
    assert.deepEqual(await readFuseFile(backing, "/dev/null"), Uint8Array.of(1));
    await writeFuseFile(fs, "/file", Uint8Array.of(255, 0, 42));
    assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(255, 0, 42));
    const [a, b] = await Promise.all([fs.lookup(fs.root, Uint8Array.of(102,105,108,101)), fs.lookup(fs.root, Uint8Array.of(102,105,108,101))]);
    assert.equal(a.ino, b.ino);
    assert.equal(a.attr.size, 3n);
    const snapshot = await fs.openSnapshot(a.ino);
    await writeFuseFile(backing, "/file", Uint8Array.of(9, 8, 7, 6));
    assert.deepEqual(await fs.read(a.ino, snapshot, 0n, 10), Uint8Array.of(255, 0, 42));
    assert.equal((await fs.getattr(a.ino, snapshot)).size, 3n);
    assert.equal(await fs.seekEnd(a.ino, snapshot), 3n);
    await fs.release(a.ino, snapshot);
    await assert.rejects(fs.read(a.ino, snapshot, 0n, 1), error => error.code === "EBADF");
    assert.ok(called.includes("openSnapshot"));
    await writeFuseFile(backing, "/file", Uint8Array.of(255, 0, 42));
    const range = await fs.openReadRange(a.ino, 1n, 3n);
    assert.deepEqual(await fs.read(a.ino, range, 1n, 2), Uint8Array.of(0, 42));
    assert.equal((await fs.getattr(a.ino, range)).size, 3n);
    await fs.release(a.ino, range);
    await assert.rejects(fs.read(a.ino, range, 1n, 1), error => error.code === "EBADF");
    const suffix = await fs.openReadRange(a.ino, 2n, undefined);
    assert.deepEqual(await fs.read(a.ino, suffix, 2n, 1), Uint8Array.of(42));
    await fs.release(a.ino, suffix);
    assert.deepEqual(ranges, [[1n, 3n], [2n, undefined]]);
    assert.ok(called.includes("openReadRange"));
    const fh = await fs.open(a.ino);
    const directory = await fs.opendir(fs.root);
    await fs.fsyncdir(fs.root, directory, false);
    await assert.rejects(fs.fsyncdir(fs.root, fh, false), error => error.code === "EBADF");
    await fs.releasedir(fs.root, directory);
    await assert.rejects(fs.fsyncdir(fs.root, directory, true), error => error.code === "EBADF");
    await assert.rejects(fs.read(a.ino, fh, -1n, 2), error => error instanceof FsError && error.code === "EINVAL");
    await assert.rejects(fs.read(a.ino, fh, 0n, 2 ** 32), error => error instanceof FsError && error.code === "EINVAL");
    await fs.forget(a.ino, 2);
    assert.deepEqual(await fs.read(a.ino, fh, 1n, 2), Uint8Array.of(0,42));
    await fs.release(a.ino, fh);
    const refs = fuseReferences(false);
    const nativeRoot = decodeResult("root", root, refs);
    const name = new TextEncoder().encode("published");
    const remote = async (op, args) => decodeResult(op, await request(encodeRequest(op, args, refs)), refs);
    const begun = await remote("publishBegin", [nativeRoot, name, { expected: null, maxBytes: 3 }]);
    assert.equal(begun.status.tag, 0);
    assert.deepEqual(await remote("publishStep", [begun.stream, {tag: 0, chunk: Uint8Array.of(0, 255)}]), {tag: 0});
    const done = await remote("publishStep", [begun.stream, {tag: 1}]);
    assert.equal(done.tag, 2);
    assert.equal(done.value.attr.size, 2n);
    await remote("forget", [done.value.ino, 1]);
    assert.deepEqual(await readFuseFile(backing, "/published"), Uint8Array.of(0,255));
    const names = ["volume1", "volume2"].map(value => new TextEncoder().encode(value));
    const files = names.map((name, source) => ({ parent: nativeRoot, name, source, expected: null }));
    const batch = await remote("publishBatchBegin", [files, {}]);
    const pulled = new Set();
    let status = batch.status;
    while (status.tag < 2) {
      const index = status.index;
      assert.ok(index === 0 || index === 1);
      const step = status.tag === 1 ? { tag: 2 } : pulled.has(index) ? { tag: 1 }
        : { tag: 0, chunk: Uint8Array.of(255, index) };
      pulled.add(index);
      status = await remote("publishBatchStep", [batch.stream, index, step]);
    }
    assert.equal(status.tag, 2);
    assert.deepEqual(status.value.map(entry => entry.attr.size), [2n, 2n]);
    for (const entry of status.value) await remote("forget", [entry.ino, 1]);
    assert.deepEqual(await readFuseFile(backing, "/volume1"), Uint8Array.of(255, 0));
    assert.deepEqual(await readFuseFile(backing, "/volume2"), Uint8Array.of(255, 1));

  } finally { await fs.destroy(); await close(); }
  try {
    assert.ok(!called.includes("destroy"));
    assert.deepEqual(await readFuseFile(backing, "/file"), Uint8Array.of(255,0,42));
  } finally { await backing.destroy(); }
});

test("the supplied device view routes the whole batch before any file source opens", async () => {
  const memory = createMemoryFuseFileSystem();
  const refused = new Error("backing admission");
  const name = new TextEncoder().encode("volume");
  const nullName = new TextEncoder().encode("null");
  let requests = 0, pulls = 0;
  const source = { [Symbol.asyncIterator]() { pulls++; throw new Error("unexpected pull"); } };
  memory.publishBatch = async (files, options) => {
    requests++;
    assert.equal(files[0].parent, memory.root);
    assert.equal(files[0].source, source);
    assert.deepEqual(files[0].name, name);
    assert.equal(options.entries[0].parent, memory.root);
    throw refused;
  };
  const view = createDeviceFuseFileSystem(memory, undefined, "null");
  const dev = await view.lookup(view.root, new TextEncoder().encode("dev"));
  const file = { parent: view.root, name, expected: null, source };
  const guards = { entries: [{ parent: view.root, name, expected: null }] };
  try {
    await assert.rejects(view.publishBatch([file, { ...file, parent: dev.ino, name: nullName }], guards), e => e.code === "EBUSY");
    assert.equal(requests, 0);
    await assert.rejects(view.publishBatch([file], guards), e => e === refused);
    assert.equal(requests, 1);
    assert.equal(pulls, 0);
  } finally { await view.forget(dev.ino, 1); await view.destroy(); await memory.destroy(); }
});

for (const operation of ["openSnapshot", "openReadRange"]) test(`${operation} wire references retain their inode until the existing release`, async () => {
  const refs = fuseReferences(false);
  const ino = refs.token("inode", 1n, 2n), handle = refs.token("file", 1n, 3n);
  refs.acquire("lookup", [], { ino, attr: {} });
  refs.acquire(operation, [ino], handle);
  refs.retire("forget", [ino, 1]);
  assert.equal(refs.key("inode", ino).id, 2n);
  assert.equal(refs.key("file", handle).id, 3n);
  refs.retire("release", [ino, handle]);
  assert.throws(() => refs.key("file", handle), error => error.code === "EBADF");
  assert.throws(() => refs.key("inode", ino), error => error.code === "EBADF");
  await refs.close();
});

for (const operation of ["openSnapshot", "openReadRange"]) test(`${operation} bridge refusal does not fall back to open or acquire a handle`, async () => {
  const called = [];
  const fs = await createFuseFileSystem(async (frame) => {
    const op = new Reader(frame).string();
    called.push(op);
    const result = new Writer();
    if (op === "root") { result.u64(1n); result.u64(1n); }
    else if (op === "pathLimits") { result.u32(0xffffffff); result.u32(0xffffffff); }
    else { assert.equal(op, operation); throw new FsError("ENOTSUP"); }
    return result.finish();
  });
  try {
    const args = operation === "openReadRange" ? [fs.root, 1n, 2n] : [fs.root];
    await assert.rejects(fs[operation](...args), error => error.code === "ENOTSUP");
    const reason = new Error("cancelled snapshot");
    await assert.rejects(fs[operation](...args, { signal: AbortSignal.abort(reason) }), error => error === reason);
  } finally { await fs.destroy(); }
  assert.deepEqual(called, ["root", "pathLimits", operation]);
});

test("native FUSE replies preserve provider diagnostics and the requested operation", () => {
  const memory = { buffer: new ArrayBuffer(4096) };
  let next = 8, failure, consumed = false, captured;
  const allocations = new Set();
  const shell = {
    sessionId: 1,
    _allocBytes(bytes) {
      const ptr = next;
      next += bytes.length;
      new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
      allocations.add(ptr);
      return {ptr, len: bytes.length};
    },
    _freeBytes({ptr}) { allocations.delete(ptr); },
    exports: {
      memory, __stack_pointer: {value: 4096},
      safe_bash_fuse_request(_session, _input, _length, cell) {
        const driver = fuseDriver(shell);
        captured = driver.context.calls.get(cell).errors;
        const text = typeof failure === "string" ? failure : driver.context.capture(failure);
        if (typeof failure !== "string") {
          assert.ok(text.startsWith((failure instanceof FsError ? failure.code : "EIO") + ":fuse-host:"));
          assert.equal(captured.size, 1);
        }
        if (consumed) return 0;
        const result = shell._allocBytes(new TextEncoder().encode(text));
        new DataView(memory.buffer).setUint32(cell, result.ptr, true);
        return -result.len;
      },
    },
  };
  createFuseImports(() => {}).attach(shell.exports);
  for (const [operation, text, code, reason] of [
    ["lookup", "ENOENT: missing entry", "ENOENT", "missing entry"],
    ["open", "EACCES: provider says: denied", "EACCES", "provider says: denied"],
  ]) {
    const frame = new Writer();
    frame.string(operation);
    failure = text;
    assert.throws(() => nativeRequest(shell, frame.finish(), undefined, true), error => {
      assert.equal(error.code, code);
      assert.equal(error.syscall, operation);
      assert.equal(error.message, `${code}: ${reason}, ${operation}`);
      return true;
    });
    assert.equal(allocations.size, 0);
  }
  const frame = new Writer();
  frame.string("lookup");
  for (failure of [new FsError("ENOENT"), new Error("private host failure"), undefined, null, false]) {
    assert.throws(() => nativeRequest(shell, frame.finish(), undefined, true), error => error === failure);
    assert.equal(allocations.size, 0);
    assert.equal(fuseDriver(shell).context.calls.size, 0);
    assert.equal(captured.size, 0);
  }
  failure = new FsError("ENOENT");
  consumed = true;
  assert.deepEqual(nativeRequest(shell, frame.finish(), undefined, true), new Uint8Array());
  assert.equal(allocations.size, 0);
  assert.equal(fuseDriver(shell).context.calls.size, 0);
  assert.equal(captured.size, 0);
});
