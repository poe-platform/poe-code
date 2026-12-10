import assert from "node:assert/strict";
import test from "node:test";
import { Reader, Writer } from "./fuse-wire.js";

test("retained messages preserve exact keys, timestamps and byte names", () => {
  const message = new Writer();
  message.string("lookup");
  message.u64(0xffffffffffffffffn);
  message.u64(0x20000000000001n);
  message.i128(-(1n << 120n));
  message.bytes(Uint8Array.of(255, 128));
  const data = message.finish();
  assert.deepEqual([...data.subarray(0, 10)], [6, 0, 0, 0, 108, 111, 111, 107, 117, 112]);
  const fields = new Reader(data);
  assert.equal(fields.string(), "lookup");
  assert.equal(fields.u64(), 0xffffffffffffffffn);
  assert.equal(fields.u64(), 0x20000000000001n);
  assert.equal(fields.i128(), -(1n << 120n));
  assert.deepEqual(fields.bytes(), Uint8Array.of(255, 128));
  fields.end();
});

test("malformed and out-of-range retained fields fail without truncation", () => {
  const writer = new Writer();
  assert.throws(() => writer.u64(1n << 64n));
  assert.throws(() => writer.u64(Number.MAX_SAFE_INTEGER));
  assert.throws(() => writer.i128(1n << 127n));
  assert.throws(() => writer.u32(-1));
  assert.throws(() => new Reader(Uint8Array.of(2)).bool());
  assert.throws(() => new Reader(Uint8Array.of(9, 0, 0, 0)).bytes());
  assert.throws(() => new Reader(Uint8Array.of(0)).end());
});

import { encodeRequest, decodeRequest, encodeResult, decodeResult, requestArity } from "./fuse-wire.js";
import { guestSource, hostPublication } from "./fuse-sources.js";

const handle = Object.freeze({});
const rev = Object.freeze({});
const refs = {
  key(kind, token) { assert.equal(token, handle); return { scope: 1n, id: 0x20000000000001n }; },
  token(kind, scope, id) { assert.equal(scope, 1n); assert.equal(id, 0x20000000000001n); return handle; },
  revisionBytes(token) { assert.equal(token, rev); return Uint8Array.of(0xca, 0xfe); },
  revision(bytes) { assert.deepEqual([...bytes], [0xca, 0xfe]); return rev; },
};

test("directory sync carries the typed inode and directory handle and one flag", () => {
  const tokens = { inode: {}, directory: {} };
  const references = {
    key(kind, token) { assert.equal(token, tokens[kind]); return { scope: 1n, id: 2n }; },
    token(kind, scope, id) { assert.deepEqual([scope, id], [1n, 2n]); return tokens[kind]; },
  };
  for (const flag of [false, true]) {
    const args = [tokens.inode, tokens.directory, flag];
    const encoded = encodeRequest("fsyncdir", args, references);
    assert.deepEqual(decodeRequest(encoded, references), { operation: "fsyncdir", args });
    assert.equal(encodeResult("fsyncdir", undefined, references).length, 0);
    assert.throws(() => decodeRequest(encoded.subarray(0, -1), references));
  }
});

test("guarded publication preserves byte names, absence, exact limits and timestamps", () => {
  const name = Uint8Array.of(255);
  const options = { expected: null, maxBytes: 5, mtimeNs: -(1n << 95n), preserveIdentity: false,
    backup: { parent: handle, name, expected: rev }, remove: [{ parent: handle, name, expected: rev }] };
  const bytes = encodeRequest("publish", [handle, name, 23, options], refs);
  const { operation, args } = decodeRequest(bytes, refs);
  assert.equal(operation, "publish");
  assert.equal(args[0], handle);
  assert.deepEqual(args[1], name);
  assert.equal(args[2], 23);
  assert.equal(args[3].mtimeNs, options.mtimeNs);
  assert.equal(args[3].expected, null);
  assert.equal(args[3].backup.expected, rev);
  assert.equal(args[3].remove[0].expected, rev);
  assert.equal(args[3].maxBytes, 5);
  assert.throws(() => decodeRequest(bytes.subarray(0, -1), refs));
  assert.deepEqual([...encodeResult("publishStep", { tag: 1 }, refs)], [1]);
  const error = { tag: 3, error: "EAGAIN" };
  assert.deepEqual(decodeResult("publishStep", encodeResult("publishStep", error, refs), refs), error);
});

test("publication byte limits encode Infinity as unbounded without admitting invalid lookup counts", () => {
  const name = Uint8Array.of(255);
  for (const operation of ["publish", "publishSymlink", "publishBatch", "publishBegin", "publishBatchBegin"]) {
    const batch = operation.startsWith("publishBatch");
    const args = maxBytes => batch
      ? [[{ parent: handle, name, source: 1, expected: null, maxBytes }], {}]
      : operation === "publishBegin" ? [handle, name, { expected: null, maxBytes }]
      : [handle, name, operation === "publishSymlink" ? name : 1, { expected: null, maxBytes }];
    for (const maxBytes of [undefined, Infinity, 0, Number.MAX_SAFE_INTEGER]) {
      const decoded = decodeRequest(encodeRequest(operation, args(maxBytes), refs), refs).args;
      assert.equal((batch ? decoded[0][0] : decoded.at(-1)).maxBytes, maxBytes === Infinity ? undefined : maxBytes);
    }
    for (const invalid of [-Infinity, -1, NaN, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => encodeRequest(operation, args(invalid), refs));
    }
  }
  assert.throws(() => encodeRequest("forget", [handle, Infinity], refs));
});

test("source admission does not acquire an iterator and close retires it exactly once", async () => {
  let opened = 0, closed = 0, pulls = 0;
  const source = { [Symbol.asyncIterator]() {
    opened++;
    return { async next() { pulls++; return { value: Uint8Array.of(255), done: false }; },
      async return() { closed++; return { done: true }; } };
  } };
  await guestSource(source).close();
  assert.equal(opened, 0);
  const item = guestSource(source);
  assert.deepEqual(await item.next(), { done: false, value: Uint8Array.of(255) });
  await Promise.all([item.close(), item.close()]);
  assert.equal(opened, 1);
  assert.equal(closed, 1);
  assert.equal(pulls, 1);
});

test("host publication grants one step per pull and can refuse without requesting source", async () => {
  const refusal = hostPublication(() => { throw new Error("refused"); }, e => e.message);
  assert.deepEqual(await refusal.status(), { tag: 3, error: "refused" });
  const chunks = [];
  const producer = hostPublication(async source => {
    for await (const chunk of source) { chunks.push(chunk); break; }
    return 7;
  }, e => e.message);
  assert.deepEqual(await producer.status(), { tag: 0 });
  assert.deepEqual(await producer.step({ tag: 0, chunk: Uint8Array.of(42) }), { tag: 1 });
  assert.deepEqual(await producer.step({ tag: 2 }), { tag: 2, value: 7 });
  assert.deepEqual(chunks, [Uint8Array.of(42)]);
});

test("pending guest source reads retain falsy abort reasons", async () => {
  for (const reason of [false, null, 0, ""]) {
    const controller = new AbortController();
    let closed = 0;
    const producer = guestSource({ [Symbol.asyncIterator]() { return {
      next: () => new Promise(() => {}),
      return: () => { closed++; return { done: true }; },
    }; } }, controller.signal);
    const reading = producer.next();
    controller.abort(reason);
    await reading.then(() => assert.fail("read resolved"), error => assert.equal(error, reason));
    await producer.close();
    assert.equal(closed, 1);
  }
});

test("concurrent JSPI callbacks restore distinct linear stacks with identical arguments", { skip: typeof WebAssembly.Suspending !== "function" }, async () => {
  const { adapterBytes, createSuspendingCallback } = await import("./stream-adapter.js");
  const { createFuseImports, fuseDriver } = await import("./fuse-driver.js");
  const module = new WebAssembly.Module(adapterBytes);
  const imports = createFuseImports((read, resume) => createSuspendingCallback(module, read, resume));
  const memory = new WebAssembly.Memory({ initial: 1 });
  const sp = new WebAssembly.Global({ value: "i32", mutable: true }, 64);
  const shell = { exports: { memory, __stack_pointer: sp } };
  imports.attach(shell.exports);
  const blocked = [], restored = [];
  const callback = fuseDriver(shell).suspend(() => new Promise(resolve => blocked.push(resolve)), () => {
    restored.push(new Uint8Array(memory.buffer)[sp.value]);
    sp.value = 64;
    return 0;
  });
  const invoke = WebAssembly.promising(callback);
  function start(value) {
    sp.value = 48;
    new Uint8Array(memory.buffer)[48] = value;
    const pending = invoke(7, 8, 9);
    assert.equal(sp.value, 64);
    return pending;
  }
  const first = start(1), second = start(2);
  blocked[1](); await second;
  blocked[0](); await first;
  assert.deepEqual(restored, [2, 1]);
});

test("batch publication routes interleaved pulls and closes by source index", async () => {
  const chunks = [];
  const publication = hostPublication(async sources => {
    const [left, right] = sources.map(source => source[Symbol.asyncIterator]());
    const first = right.next(), second = left.next();
    chunks.push((await first).value, (await second).value);
    await Promise.all([left.return(), right.return()]);
    return [];
  }, String, 2);
  assert.deepEqual(await publication.status(), { tag: 0, index: 1 });
  assert.throws(() => publication.step({ tag: 0, chunk: Uint8Array.of(5) }, 0));
  assert.deepEqual(await publication.step({ tag: 0, chunk: Uint8Array.of(7) }, 1), { tag: 0, index: 0 });
  assert.deepEqual(await publication.step({ tag: 0, chunk: Uint8Array.of(8) }, 0), { tag: 1, index: 0 });
  assert.deepEqual(await publication.step({ tag: 2 }, 0), { tag: 1, index: 1 });
  assert.deepEqual(await publication.step({ tag: 2 }, 1), { tag: 2, value: [] });
  assert.deepEqual(chunks, [Uint8Array.of(7), Uint8Array.of(8)]);
});

test("abort releases a publication while a generator queues return behind its blocked pull", async () => {
  const abort = new AbortController();
  let unblock, finished = false;
  const blocked = new Promise(resolve => { unblock = resolve; });
  const source = guestSource((async function* () {
    try { await blocked; yield Uint8Array.of(1); } finally { finished = true; }
  })(), abort.signal);
  const read = source.next();
  abort.abort(null);
  await assert.rejects(read, reason => reason === null);
  await source.close();
  assert.equal(finished, false);
  unblock();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, true);
});

test("hard-link admission carries the two prospective byte coordinates without any mutation fields", () => {
  const coordinates = [handle, Uint8Array.of(0xff), handle, Uint8Array.of(0xfe)];
  const frame = encodeRequest("checkLink", coordinates, refs);
  assert.deepEqual(decodeRequest(frame, refs), { operation: "checkLink", args: coordinates });
  assert.equal(encodeResult("checkLink", undefined, refs).length, 0);
});

test("guarded file, symlink and hard-link publication encode backup displacement after the backup guards", () => {
  const name = Uint8Array.of(255);
  const backup = { parent: handle, name, expected: rev, ancestors: [{ parent: handle, name, ino: handle }] };
  for (const rename of [false, true]) {
    const options = { expected: rev, backup: { ...backup, rename } };
    for (const [op, args] of [
      ["publish", [handle, name, 12, options]],
      ["publishSymlink", [handle, name, name, options]],
      ["link", [handle, handle, name, options]],
    ]) {
      const decoded = decodeRequest(encodeRequest(op, args, refs), refs).args.at(-1);
      assert.equal(decoded.backup.rename, rename);
      assert.deepEqual(decoded.backup.ancestors, backup.ancestors);
      assert.equal(decoded.backup.expected, rev);
    }
  }
  const opts = { expected: rev, preserveIdentity: true, backup: { ...backup, rename: true } };
  assert.throws(() => encodeRequest("publish", [handle, name, 1, opts], refs), e => e.code === "EINVAL");
  assert.equal(decodeRequest(encodeRequest("link", [handle, handle, name, { expected: null }], refs), refs).args[3].backup, undefined);
});

test("access preserves an absent or exact appended byte count", () => {
  const frame = options => encodeRequest("access", [handle, 2, { writeOperation: "append", ...options }], refs);
  const base = frame({});
  assert.deepEqual(decodeRequest(base, refs).args[2], { writeOperation: "append" });
  for (const size of [0n, (1n << 64n) - 1n]) {
    const withSize = frame({ appendBytes: size });
    assert.equal(withSize.length, base.length + 8);
    assert.deepEqual(withSize.subarray(0, -8), base);
    assert.equal(decodeRequest(withSize, refs).args[2].appendBytes, size);
    assert.throws(() => decodeRequest(withSize.subarray(0, -1), refs));
  }
  for (const size of [1, -1n, 1n << 64n]) assert.throws(() => frame({ appendBytes: size }));
});

test("follow confirmation carries rooted byte paths and borrows each inode", () => {
  const proof = { root: handle, link: { parent: handle, name: Uint8Array.of(255), ino: handle },
    operand: Uint8Array.of(47, 255), canonical: Uint8Array.of(47, 254),
    confined: true, followFinal: false, allowMissing: true, absolutePrefix: Uint8Array.of(47, 128) };
  const frame = encodeRequest("confirmFollow", [proof], refs);
  assert.deepEqual(decodeRequest(frame, refs), { operation: "confirmFollow", args: [proof] });
  assert.throws(() => decodeRequest(frame.subarray(0, -1), refs));
});

test("snapshot acquisition carries only its inode and returns a typed file handle", () => {
  const tokens = { inode: {}, file: {} };
  const references = {
    key(kind, token) { assert.equal(token, tokens[kind]); return { scope: 1n, id: 0xffffffffffffffffn }; },
    token(kind, scope, id) { assert.deepEqual([scope, id], [1n, 0xffffffffffffffffn]); return tokens[kind]; },
  };
  const frame = encodeRequest("openSnapshot", [tokens.inode], references);
  const reader = new Reader(frame);
  assert.equal(reader.string(), "openSnapshot");
  assert.equal(reader.u64(), 1n);
  assert.equal(reader.u64(), 0xffffffffffffffffn);
  reader.end();
  assert.equal(requestArity("openSnapshot"), 1);
  assert.deepEqual(decodeRequest(frame, references), { operation: "openSnapshot", args: [tokens.inode] });
  assert.equal(decodeResult("openSnapshot", encodeResult("openSnapshot", tokens.file, references), references), tokens.file);
  assert.throws(() => decodeRequest(frame.subarray(0, -1), references));
  assert.throws(() => decodeRequest(Uint8Array.from([...frame, 0]), references));
});

test("empty optional guard lists stay absent while required arrays and explicit options survive", () => {
  const name = Uint8Array.of(255);
  for (const guards of [{}, { entries: [], ancestors: [] }]) {
    const options = { materialize: true, ownCleanup: false, expected: null, ...guards };
    const decoded = decodeRequest(encodeRequest("mkdir", [handle, name, undefined, options], refs), refs).args[3];
    assert.deepEqual(decoded, { materialize: true, ownCleanup: false, expected: null });
    const publication = decodeRequest(encodeRequest("publish", [handle, name, 1,
      { expected: null, remove: [], ...guards }], refs), refs).args[3];
    assert.deepEqual(publication, { expected: null, ownCleanup: false, preserveIdentity: false });
  }
  const guards = {
    entries: [{ parent: handle, name, expected: null }, { parent: handle, name, expected: rev }],
    ancestors: [{ parent: handle, name, ino: handle }],
  };
  assert.deepEqual(decodeRequest(encodeRequest("checkEntries", [guards], refs), refs).args, [guards]);
  const result = { entries: [], eof: false };
  assert.deepEqual(decodeResult("readdir", encodeResult("readdir", result, refs), refs), result);
  assert.deepEqual(decodeRequest(encodeRequest("publishBatch", [[], {}], refs), refs).args, [[], {}]);
});

test("range acquisition preserves exact optional bounds and a typed ordinary file handle", () => {
  const tokens = { inode: {}, file: {} }, maximum = 0xffffffffffffffffn;
  const references = {
    key(kind, token) { assert.equal(token, tokens[kind]); return { scope: 1n, id: maximum }; },
    token(kind, scope, id) { assert.deepEqual([scope, id], [1n, maximum]); return tokens[kind]; },
  };
  for (const end of [undefined, maximum]) {
    const args = [tokens.inode, maximum - 1n, end];
    const frame = encodeRequest("openReadRange", args, references);
    const reader = new Reader(frame);
    assert.equal(reader.string(), "openReadRange");
    assert.equal(reader.u64(), 1n);
    assert.equal(reader.u64(), maximum);
    assert.equal(reader.u64(), maximum - 1n);
    assert.equal(reader.bool(), end !== undefined);
    if (end !== undefined) assert.equal(reader.u64(), end);
    reader.end();
    assert.equal(requestArity("openReadRange"), 3);
    assert.deepEqual(decodeRequest(frame, references), { operation: "openReadRange", args });
    assert.equal(decodeResult("openReadRange", encodeResult("openReadRange", tokens.file, references), references), tokens.file);
    assert.throws(() => decodeRequest(frame.subarray(0, -1), references));
    assert.throws(() => decodeRequest(Uint8Array.from([...frame, 0]), references));
  }
  assert.throws(() => encodeRequest("openReadRange", [tokens.inode, -1n, undefined], references));
  assert.throws(() => encodeRequest("openReadRange", [tokens.inode, 0n, maximum + 1n], references));
});
