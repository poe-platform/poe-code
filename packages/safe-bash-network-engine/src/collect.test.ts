import assert from "node:assert/strict";
import test from "node:test";
import { collectNetworkBytes } from "./shared.js";

test("fragmented buffered input does not allocate once per chunk", async t => {
  const byte = new Uint8Array([42]);
  const empty = new Uint8Array(0);
  const expected = new Uint8Array(16384).fill(42);
  let allocations = 0;
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); },
  }));
  const source = (async function* () {
    for (let i = 0; i < expected.length; i++) { yield empty; yield byte; }
  })();
  const bytes = await collectNetworkBytes(source, { signal: new AbortController().signal, maxBytes: Infinity });
  assert.deepEqual(bytes, expected);
  assert.equal(bytes.buffer.byteLength, expected.length);
  assert.ok(allocations < 64, `Allocated ${allocations} arrays for 16 KiB of fragmented input`);
});

for (const lengths of [[], [0, 0], [1, 4095, 1], [3, 8192, 5, 4096, 7], [4095, 2, 4097, 1]])
  test(`buffered input owns borrowed chunks and returns exact storage: ${lengths.join(",")}`, async () => {
    let closed = false;
    const expected = Uint8Array.from(lengths.flatMap((length, index) => Array<number>(length).fill(index + 1)));
    const source = (async function* () {
      const borrowed = new Uint8Array(8194);
      try {
        for (const [index, length] of lengths.entries()) {
          borrowed.fill(index + 1);
          yield borrowed.subarray(1, length + 1);
        }
      } finally { borrowed.fill(255); closed = true; }
    })();
    const bytes = await collectNetworkBytes(source, { signal: new AbortController().signal, maxBytes: Infinity });
    assert.deepEqual(bytes, expected);
    assert.equal(bytes.byteOffset, 0);
    assert.equal(bytes.buffer.byteLength, expected.length);
    assert.equal(closed, true);
  });

for (const failure of ["abort", "read"])
  test(`buffered input closes its source and preserves the ${failure} error`, async () => {
    const controller = new AbortController();
    const reason = new Error(failure);
    let closed = false;
    const source = (async function* () {
      try {
        yield new Uint8Array([1, 2, 3]);
        if (failure === "read") throw reason;
        controller.abort(reason);
        yield new Uint8Array([4]);
      } finally { closed = true; }
    })();
    await assert.rejects(collectNetworkBytes(source, { signal: controller.signal, maxBytes: Infinity }), error => error === reason);
    assert.equal(closed, true);
  });

test("finite buffered input still rejects its quota and closes its source", async () => {
  let closed = false;
  const source = (async function* () {
    try { yield new Uint8Array([1, 2]); yield new Uint8Array([3, 4]); }
    finally { closed = true; }
  })();
  await assert.rejects(collectNetworkBytes(source, { signal: new AbortController().signal, maxBytes: 3 }));
  assert.equal(closed, true);
});
