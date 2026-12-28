import assert from "node:assert/strict";
import test from "node:test";
import { ArchiveMetadataMap, type ArchiveMetadataFactory } from "./commands/archive/metadata.js";

async function fixture(t: test.TestContext, keyLength = 80, chunkSize = 65536, payloadLength = 20000) {
  const controller = new AbortController();
  const slab = new Uint8Array(65536);
  const reads: { index: boolean; offset: number; length: number; available: number }[] = [];
  let opened = 0, live = 0;
  const state: { borrowed: boolean; transform(bytes: Uint8Array, index: boolean): Uint8Array } = { borrowed: false, transform: bytes => bytes };
  const factory: ArchiveMetadataFactory = async () => {
    const index = opened++ % 2 === 1;
    let bytes = new Uint8Array(), closed = false;
    live++;
    return {
      async append(chunk) {
        const next = new Uint8Array(bytes.length + chunk.length);
        next.set(bytes); next.set(chunk, bytes.length); bytes = next;
      },
      async finish() { return { size: bytes.length, async read(offset, length) {
        controller.signal.throwIfAborted();
        assert.equal(closed, false);
        reads.push({ index, offset, length, available: bytes.length - offset });
        const result = state.transform(bytes.slice(offset, offset + Math.min(length, chunkSize)), index);
        if (!state.borrowed) return result;
        slab.fill(0); slab.set(result);
        return slab.subarray(0, result.length);
      } }; },
      async close() { if (!closed) { live--; closed = true; bytes = new Uint8Array(); } },
    };
  };
  const map = new ArchiveMetadataMap<string>(factory, controller.signal, 2);
  t.after(async () => { await map.close(); assert.equal(live, 0); });
  const prefix = "p".repeat(keyLength);
  const values = ["x".repeat(payloadLength), "y".repeat(payloadLength)];
  await map.set(prefix + "a", values[0]!);
  await map.set(prefix + "z", values[1]!);
  reads.length = 0;
  return { map, prefix, values, reads, state, controller };
}

test("nonmatching metadata probes read complete records without copying their payloads", async t => {
  const f = await fixture(t);
  let copies = 0;
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      if (typeof args[0] === "number" && args[0] > 16384) copies++;
      return Reflect.construct(target, args);
    },
  }));
  assert.equal(await f.map.get(f.prefix + "m"), undefined);
  assert.equal(f.reads.length, 4, "both binary probes read their index and complete record");
  const recordLength = f.reads[1]!.available;
  assert.deepEqual(f.reads.map(({ index, offset, length }) => ({ index, offset, length })), [
    { index: true, offset: 16, length: 16 }, { index: false, offset: recordLength, length: recordLength },
    { index: true, offset: 0, length: 16 }, { index: false, offset: 0, length: recordLength },
  ]);
  assert.equal(copies, 0, "a nonmatching record needs no second payload buffer");
});

for (const chunkSize of [512, 65536]) for (const keyLength of [4, 64, 80, 66000]) {
  test(`metadata probes preserve borrowed buffers: chunks=${chunkSize}, key=${keyLength}`, async t => {
    const f = await fixture(t, keyLength, chunkSize);
    f.state.borrowed = true;
    assert.equal(await f.map.get(f.prefix + "m"), undefined);
    assert.equal(await f.map.get(f.prefix + "a"), f.values[0]);
    assert.equal(await f.map.get(f.prefix + "z"), f.values[1]);
    const reads = f.reads.length;
    assert.equal(await f.map.get("q"), undefined);
    assert.equal(f.reads.length, reads, "an out-of-range key needs no staged reads");
    const expected = [[f.prefix + "a", f.values[0]], [f.prefix + "z", f.values[1]]];
    const sorted = [], entries = [];
    for await (const entry of f.map.sortedEntries()) sorted.push(entry);
    for await (const entry of f.map.entries()) entries.push(entry);
    assert.deepEqual(sorted, expected);
    assert.deepEqual(entries, expected);
  });
}

test("metadata probes retain complete multi-read values", async t => {
  const f = await fixture(t, 80, 65536, 70000);
  f.state.borrowed = true;
  assert.equal(await f.map.get(f.prefix + "m"), undefined);
  assert.equal(await f.map.get(f.prefix + "a"), f.values[0]);
  assert.equal(await f.map.get(f.prefix + "z"), f.values[1]);
});

for (const fault of ["truncated", "oversized", "utf8", "separator", "json", "object", "pointer"]) {
  for (const query of ["a", "m"]) test(`metadata ${query === "m" ? "miss" : "hit"} validates ${fault}`, async t => {
    const f = await fixture(t);
    f.state.transform = (bytes, index) => {
      if (index) {
        if (fault === "pointer") new DataView(bytes.buffer, bytes.byteOffset).setBigUint64(8, 2n ** 63n, true);
        return bytes;
      }
      if (fault === "truncated") return new Uint8Array();
      if (fault === "oversized") return new Uint8Array(bytes.length + 1);
      if (fault === "utf8") bytes[0] = 255;
      if (fault === "separator") bytes[bytes.indexOf(10)] = 32;
      if (fault === "json") bytes[0] = 33;
      if (fault === "object") {
        bytes.fill(32, 0, bytes.indexOf(10)); bytes[0] = 123; bytes[1] = 125;
      }
      return bytes;
    };
    await assert.rejects(f.map.get(f.prefix + query), error => {
      assert.ok(error instanceof Error);
      if (["truncated", "oversized", "pointer"].includes(fault)) assert.equal(error.message, "ZIP truncated staged metadata");
      else if (fault === "separator") assert.equal(error.message, "ZIP invalid staged metadata");
      else assert.equal(error.name, fault === "json" ? "SyntaxError" : "TypeError");
      return true;
    });
  });
}

for (const cancel of [false, true]) for (const failAt of [1, 2, 3, 4]) {
  test(`metadata miss preserves ${cancel ? "cancellation" : "read quota"} at read ${failAt}`, async t => {
    const f = await fixture(t);
    const failure = new Error(cancel ? "cancelled read" : "read quota exceeded");
    f.state.transform = bytes => {
      if (f.reads.length === failAt) {
        if (cancel) { f.controller.abort(failure); f.controller.signal.throwIfAborted(); }
        throw failure;
      }
      return bytes;
    };
    await assert.rejects(f.map.get(f.prefix + "m"), error => error === failure);
    assert.equal(f.reads.length, failAt);
  });
}
