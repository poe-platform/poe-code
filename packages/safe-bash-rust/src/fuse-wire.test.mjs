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

import { encodeRequest, decodeRequest, encodeResult, decodeResult } from "./fuse-wire.js";
import { guestSource, hostPublication } from "./fuse-sources.js";

const handle = Object.freeze({});
const rev = Object.freeze({});
const refs = {
  key(kind, token) { assert.equal(token, handle); return { scope: 1n, id: 0x20000000000001n }; },
  token(kind, scope, id) { assert.equal(scope, 1n); assert.equal(id, 0x20000000000001n); return handle; },
  revisionBytes(token) { assert.equal(token, rev); return Uint8Array.of(0xca, 0xfe); },
  revision(bytes) { assert.deepEqual([...bytes], [0xca, 0xfe]); return rev; },
};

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
