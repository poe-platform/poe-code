import assert from "node:assert/strict";
import test from "node:test";
import { ArchiveMetadataMap, type ArchiveMetadataFactory } from "./commands/archive/metadata.js";

function storage() {
  let reads = 0, live = 0;
  const factory: ArchiveMetadataFactory = async () => {
    const chunks: Uint8Array[] = [];
    let bytes = new Uint8Array(), closed = false;
    live++;
    return {
      async append(chunk) { chunks.push(chunk.slice()); },
      async finish() {
        bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        chunks.length = 0;
        return { size: bytes.length, async read(offset, length) {
          assert.equal(closed, false);
          reads++;
          return bytes.slice(offset, offset + length);
        } };
      },
      async close() { if (!closed) { live--; closed = true; chunks.length = 0; bytes = new Uint8Array(); } },
    };
  };
  return { factory, get reads() { return reads; }, get live() { return live; } };
}

for (const count of [512, 2048, 4096]) test(`metadata bounds staged searches across ${count} records`, async t => {
  const store = storage();
  const map = new ArchiveMetadataMap<number>(store.factory, new AbortController().signal);
  try {
    // A permutation exercises insertion order independently of the sorted runs.
    const expected = new Map<string, number>();
    for (let index = 0; index < count; index++) {
      const value = index * 31 % count;
      const key = String(value).padStart(6, "0");
      await map.set(key, value); expected.set(key, value);
    }
    const before = store.reads;
    const entries = [];
    for await (const entry of map.entries()) entries.push(entry);
    assert.deepEqual(entries, [...expected]);
    const reads = store.reads - before;
    t.diagnostic(`${reads} reads for insertion-order traversal`);
    assert.ok(reads <= count * 12, `indexed traversal must avoid full-run binary probes: ${reads}`);
    const sorted = [];
    for await (const entry of map.sortedEntries()) sorted.push(entry);
    assert.deepEqual(sorted, [...expected].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  } finally { await map.close(); }
  assert.equal(store.live, 0);
});

test("searches and merges leave staged payloads encoded until a value is requested", async t => {
  const store = storage();
  const payload = { payloadSentinel: [new Date(123456), 123n, Uint8Array.of(0, 255), undefined] };
  const map = new ArchiveMetadataMap<typeof payload>(store.factory, new AbortController().signal);
  const parse = JSON.parse;
  let decoded = 0;
  t.mock.method(JSON, "parse", (text: string) => {
    if (text.includes("payloadSentinel")) decoded++;
    return parse(text);
  });
  try {
    for (let index = 0; index < 256; index++) await map.set(String(index).padStart(4, "0"), payload);
    assert.equal(await map.has("0000!"), false);
    assert.equal(await map.has("0123"), true);
    assert.equal(decoded, 0, "insertion, merging and key searches must not decode values");
    const value = await map.get("0123");
    assert.deepEqual(value, payload);
    assert.equal(decoded, 1);
    value!.payloadSentinel.length = 0;
    assert.deepEqual(await map.get("0123"), payload, "callers cannot mutate staged values");
    decoded = 0;
    for await (const [, value] of map.entries()) assert.deepEqual(value, payload);
    assert.equal(decoded, 256, "each returned value is decoded once during traversal");
  } finally { await map.close(); }
  assert.equal(store.live, 0);
});

test("truncated fence prefixes preserve long, escaped and surrogate keys across merges", async () => {
  const store = storage();
  const map = new ArchiveMetadataMap<number>(store.factory, new AbortController().signal);
  const expected = new Map<string, number>();
  try {
    const prefixes = ["", "\n\u0000", "x".repeat(63), "x".repeat(64), "x".repeat(64) + "😀", "x".repeat(2000), "\ud800"];
    for (let index = 0; index < 1024; index++) {
      const key = prefixes[index % prefixes.length]! + String(index * 31 % 1024).padStart(4, "0");
      await map.set(key, index); expected.set(key, index);
    }
    for (const [key, value] of expected) {
      assert.equal(await map.get(key), value);
      assert.equal(await map.has(key + "!"), false);
      if (value % 7 === 0) {
        await map.delete(key);
        await map.set(key, -value - 1);
      }
    }
    for (const [key, value] of [...expected]) if (value % 7 === 0) { expected.delete(key); expected.set(key, -value - 1); }
    const entries = [], sorted = [];
    for await (const entry of map.entries()) entries.push(entry);
    for await (const entry of map.sortedEntries()) sorted.push(entry);
    assert.deepEqual(entries, [...expected]);
    assert.deepEqual(sorted, [...expected].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  } finally { await map.close(); }
  assert.equal(store.live, 0);
});
