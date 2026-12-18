import assert from "node:assert/strict";
import test from "node:test";
import { ArchiveMetadataMap, type ArchiveMetadataFactory } from "./commands/archive/metadata.js";

function fixture(failCloseAt = 0, abortAppendAt = 0) {
  const controller = new AbortController();
  const failure = new Error("close failed");
  const aborted = new Error("merge aborted");
  const spools: Array<{ bytes: Uint8Array; closed: boolean; closeCalls: number }> = [];
  const factory: ArchiveMetadataFactory = async () => {
    const spool = { bytes: new Uint8Array(), closed: false, closeCalls: 0 };
    const number = spools.push(spool);
    return {
      async append(chunk) {
        assert.equal(spool.closed, false);
        const bytes = new Uint8Array(spool.bytes.length + chunk.length);
        bytes.set(spool.bytes);
        bytes.set(chunk, spool.bytes.length);
        spool.bytes = bytes;
        if (number === abortAppendAt) controller.abort(aborted);
      },
      async finish() {
        return { size: spool.bytes.length, async read(offset, length) {
          assert.equal(spool.closed, false);
          return spool.bytes.slice(offset, offset + length);
        } };
      },
      async close() {
        spool.closeCalls++;
        spool.closed = true;
        spool.bytes = new Uint8Array();
        if (number === failCloseAt) throw failure;
      },
    };
  };
  const map = new ArchiveMetadataMap<number>(factory, controller.signal, 1);
  return { map, spools, failure, aborted };
}

// With window 1, the first insertion owns spools 1–4; the next insertion
// merges fresh order spools 5–6 with prior order spools 1–2 into spools 7–8.
for (const spool of [1, 2, 5, 6]) {
  test(`merged metadata is retired when input spool ${spool} fails to close`, async () => {
    const f = fixture(spool);
    try {
      await f.map.set("a", 1);
      await assert.rejects(f.map.set("b", 2), error => error === f.failure);
      assert.equal(f.spools.length, 8);
      assert.ok(f.spools[6]!.closed && f.spools[7]!.closed, "uninstalled merged spools must be retired immediately");
    } finally { await f.map.close(); }
    assert.ok(f.spools.every(spool => spool.closed));
    assert.deepEqual(f.spools.map(spool => spool.closeCalls), Array(8).fill(1));
    assert.equal(f.spools.reduce((size, spool) => size + spool.bytes.length, 0), 0);
  });
}

test("abort during a metadata merge retires partial output and fresh input", async () => {
  const f = fixture(0, 7);
  try {
    await f.map.set("a", 1);
    await assert.rejects(f.map.set("b", 2), error => error === f.aborted);
    assert.equal(f.spools.length, 8);
    assert.ok(f.spools.slice(4).every(spool => spool.closed));
  } finally { await f.map.close(); }
  assert.deepEqual(f.spools.map(spool => spool.closeCalls), Array(8).fill(1));
  assert.equal(f.spools.filter(spool => !spool.closed).length, 0);
  assert.equal(f.spools.reduce((size, spool) => size + spool.bytes.length, 0), 0);
});

test("metadata merges preserve map semantics with logarithmic live runs", async () => {
  const f = fixture();
  const expected = new Map<string, number>();
  try {
    for (let number = 0; number < 32; number++) {
      const key = String(31 - number);
      await f.map.set(key, number);
      expected.set(key, number);
      assert.ok(f.spools.filter(spool => !spool.closed).length <= 4 * (Math.floor(Math.log2(number + 1)) + 1));
    }
    await f.map.set("20", 99); expected.set("20", 99);
    assert.equal(await f.map.delete("25"), expected.delete("25"));
    assert.equal(await f.map.delete("missing"), false);
    assert.equal(await f.map.has("25"), false);
    await f.map.set("25", 100); expected.set("25", 100);
    assert.equal(f.map.size, expected.size);
    for (const [key, value] of expected) assert.equal(await f.map.get(key), value);
    const entries = [], sorted = [];
    for await (const entry of f.map.entries()) entries.push(entry);
    for await (const entry of f.map.sortedEntries()) sorted.push(entry);
    assert.deepEqual(entries, [...expected]);
    assert.deepEqual(sorted, [...expected].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  } finally { await f.map.close(); }
  assert.ok(f.spools.every(spool => spool.closeCalls === 1 && spool.closed));
  assert.equal(f.spools.reduce((size, spool) => size + spool.bytes.length, 0), 0);
});
