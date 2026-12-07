import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {crc32} from "node:zlib";
import test from "node:test";
import {filterPngRow, RustPngRowDecoder, unfilterPngRow} from "./png.js";

test("complete PNG rows use bounded transfers for arbitrary PDF component strides", () => {
  const vectors = readFileSync(new URL("../tests/fixtures/png-filters.txt", import.meta.url), "utf8");
  for (const line of vectors.trim().split("\n").filter(line => !line.startsWith("#"))) {
    const [length, previousLength, stride, filter, checksum] = line.split(" ").map(Number) as [number, number, number, number, number];
    if (stride === 0) continue;
    const backing = new Uint8Array(length + 2).fill(61), row = backing.subarray(1, -1);
    row.set(Uint8Array.from({length}, (_, i) => i * 197 + 11));
    const previous = Uint8Array.from({length: previousLength}, (_, i) => i * 73 + 91), before = previous.slice();
    unfilterPngRow(row, previous, stride, filter);
    assert.equal(crc32(row), checksum, line);
    assert.deepEqual(previous, before);
    assert.equal(backing[0], 61);
    assert.equal(backing[backing.length - 1], 61);
  }
});

test("complete PNG rows reject invalid metadata and byte views", () => {
  for (const stride of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => unfilterPngRow(new Uint8Array(), new Uint8Array(), stride, 0), RangeError);
  }
  for (const filter of [-1, 5, 1.5, NaN]) assert.throws(() => unfilterPngRow(new Uint8Array(), new Uint8Array(), 1, filter), RangeError);
  assert.throws(() => unfilterPngRow([] as unknown as Uint8Array, new Uint8Array(), 1, 0), TypeError);
});

test("PNG reconstruction matches independent vectors across Wasm and row chunks", () => {
  const vectors = readFileSync(new URL("../tests/fixtures/png-filters.txt", import.meta.url), "utf8");
  for (const line of vectors.trim().split("\n")) {
    if (line.startsWith("#")) continue;
    const [length, previousLength, stride, filter, checksum] = line.split(" ").map(Number) as [number, number, number, number, number];
    if (stride < 1 || stride > 8) continue;
    const previous = Uint8Array.from({length: previousLength}, (_, i) => i * 73 + 91);
    for (const window of length < 40 ? [1, 7] : [4096, 65537]) {
      const row = Uint8Array.from({length}, (_, i) => i * 197 + 11);
      const decoder = new RustPngRowDecoder(stride, filter);
      try {
        for (let offset = 0; offset < length; offset += window) {
          decoder.push(row.subarray(offset, offset + window), previous.subarray(offset, offset + window));
        }
        assert.equal(crc32(row), checksum, `${line}, window=${window}`);
      } finally { decoder.close(); }
    }
  }
});

test("PNG filtering and adaptive selection match independent vectors beyond Wasm transfer boundaries", () => {
  const vectors = readFileSync(new URL("../tests/fixtures/png-filters.txt", import.meta.url), "utf8")
    .trim().split("\n").filter(line => !line.startsWith("#")).map(line => line.split(" ").map(Number));
  for (let index = 0; index < vectors.length; index += 5) {
    const group = vectors.slice(index, index + 5);
    const [length, previousLength, stride] = group[0]! as [number, number, number];
    if (stride < 1 || stride > 8) continue;
    const previous = Uint8Array.from({length: previousLength}, (_, i) => i * 73 + 91);
    const previousChecksum = crc32(previous);
    const best = group.reduce((best, vector, candidate) => vector[6]! < group[best]![6]! ? candidate : best, 0);
    for (let filter = 0; filter <= 5; filter++) {
      const backing = new Uint8Array(length + 2).fill(61);
      const row = backing.subarray(1, -1);
      row.set(Uint8Array.from({length}, (_, i) => i * 197 + 11));
      const selected = filterPngRow(row, previous, stride, filter);
      assert.equal(selected, filter === 5 ? best : filter);
      assert.equal(crc32(row), group[selected]![5], `${length} ${previousLength} ${stride} ${filter}`);
      assert.equal(backing[0], 61);
      assert.equal(backing[backing.length - 1], 61);
      assert.equal(crc32(previous), previousChecksum);
    }
  }
});

test("PNG row decoder rejects invalid metadata and closed use", () => {
  for (const stride of [0, -1, 9, 1.5, NaN]) {
    assert.throws(() => new RustPngRowDecoder(stride, 0), RangeError);
    assert.throws(() => filterPngRow(new Uint8Array(), new Uint8Array(), stride, 0), RangeError);
  }
  for (const filter of [-1, 6, 1.5, NaN]) assert.throws(() => filterPngRow(new Uint8Array(), new Uint8Array(), 4, filter), RangeError);
  for (const filter of [-1, 5, 1.5, NaN]) assert.throws(() => new RustPngRowDecoder(4, filter), RangeError);
  const decoder = new RustPngRowDecoder(4, 0);
  decoder.close(); decoder.close();
  assert.throws(() => decoder.push(new Uint8Array(), new Uint8Array()), /closed/);
});
