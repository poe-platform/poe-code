import assert from "node:assert/strict";
import test from "node:test";
import { ZipRanges } from "./zip/ranges.js";

for (const chunkSize of [1, 7, 512, 65536]) test(`ZIP numeric windows handle short reads and boundaries, chunkSize=${chunkSize}`, async () => {
  const bytes = Uint8Array.from({ length: 20000 }, (_, index) => index % 251);
  const ranges = new ZipRanges({ size: bytes.length, async read(offset, length) {
    assert.ok(length <= chunkSize);
    return bytes.slice(offset, offset + Math.min(length, 3));
  } }, new AbortController().signal, chunkSize);
  const view = new DataView(bytes.buffer);
  for (const offset of [4093, 16384, 8191, 4093, 0, bytes.length - 8])
    assert.equal(await ranges.getBigUint64(offset, true), view.getBigUint64(offset, true));
});

test("ZIP windows evict older headers and payload reads leave both windows resident", async () => {
  const bytes = new Uint8Array(65536);
  const reads: number[] = [];
  const ranges = new ZipRanges({ size: bytes.length, async read(offset, length) {
    reads.push(offset);
    return bytes.slice(offset, offset + length);
  } }, new AbortController().signal, 65536);
  for (const offset of [0, 8192, 0, 16384, 0]) await ranges.getUint32(offset, true);
  assert.deepEqual(reads, [0, 8192, 16384]);
  for await (const chunk of ranges.stream(32768, 4096)) assert.equal(chunk.length, 4096);
  await ranges.getUint32(0, true);
  await ranges.getUint32(16384, true);
  assert.deepEqual(reads, [0, 8192, 16384, 32768]);
  await ranges.getUint32(8192, true);
  assert.deepEqual(reads, [0, 8192, 16384, 32768, 8192]);
});

test("ZIP cached numeric reads still reject cancellation", async () => {
  const controller = new AbortController();
  const ranges = new ZipRanges({ size: 16, async read(_offset, length) { return new Uint8Array(length); } }, controller.signal, 512);
  await ranges.getUint32(0, true);
  controller.abort(false);
  await assert.rejects(ranges.getUint32(0, true), reason => reason === false);
});

test("ZIP metadata windows own exact-sized buffers even when source reads are borrowed", async () => {
  const storage = Uint8Array.from({ length: 2000 }, (_, index) => index % 251);
  const bytes = storage.subarray(17, 1517);
  const ranges = new ZipRanges({ size: bytes.length, async read(offset, length) {
    return bytes.subarray(offset, offset + Math.min(length, 211));
  } }, new AbortController().signal, 512);
  const owned = await ranges.subarray(512, 1032);
  assert.equal(owned.byteOffset, 0);
  assert.equal(owned.buffer.byteLength, owned.byteLength);
  assert.notEqual(owned.buffer, bytes.buffer);
  const field = await ranges.view(700, 4);
  assert.equal(field.byteOffset, 188);
  assert.equal(field.buffer.byteLength, 520);
  assert.notEqual(field.buffer, bytes.buffer);
  assert.deepEqual(new Uint8Array(field.buffer), bytes.subarray(512, 1032));
});

for (const width of [2, 4]) test(`ZIP cached ${width}-byte fields preserve unsigned values, overlap order and eviction`, async () => {
  const bytes = new Uint8Array(16384).fill(0xff);
  const reads: number[] = [];
  const ranges = new ZipRanges({ size: bytes.length, async read(offset, length) {
    reads.push(offset);
    return bytes.slice(offset, offset + length);
  } }, new AbortController().signal, 65536);
  const cached = (offset: number) => width === 2 ? ranges.cachedUint16(offset) : ranges.cachedUint32(offset);
  const maximum = width === 2 ? 0xffff : 0xffffffff;
  assert.equal(cached(4096), undefined);
  assert.deepEqual(reads, []);
  await ranges.getUint32(0, true);
  bytes.fill(0, 4096, 4104);
  await ranges.getUint32(4101, true);
  // Both windows cover this field. The older window must win, then become newest.
  assert.equal(cached(4096), maximum);
  assert.equal(cached(4096), 0);
  assert.equal(cached(4096), maximum);
  await ranges.getUint32(12288, true);
  assert.equal(cached(0), maximum);
  assert.equal(cached(4104 - width + 1), undefined);
  assert.equal(cached(-1), undefined);
  assert.equal(cached(bytes.length - width + 1), undefined);
  assert.deepEqual(reads, [0, 4096, 12288]);
});

test("ZIP cached little-endian fields reject cancellation without another read", async () => {
  const controller = new AbortController();
  let reads = 0;
  const ranges = new ZipRanges({ size: 16, async read(_offset, length) {
    reads++;
    return new Uint8Array(length);
  } }, controller.signal, 512);
  await ranges.getUint32(0, true);
  controller.abort(false);
  assert.throws(() => ranges.cachedUint32(0), reason => reason === false);
  assert.throws(() => ranges.cachedUint16(0), reason => reason === false);
  assert.throws(() => ranges.cachedUint16(32), reason => reason === false);
  assert.equal(reads, 1);
});

test("ZIP header bytes reuse owned windows while payloads still read retained storage", async () => {
  const bytes = Uint8Array.from({ length: 20000 }, (_, index) => index % 251);
  const controller = new AbortController();
  let reads = 0;
  const ranges = new ZipRanges({ size: bytes.length, async read(offset, length) {
    reads++;
    return bytes.subarray(offset, offset + Math.min(length, 113));
  } }, controller.signal, 512);
  await ranges.getUint32(512, true);
  const before = reads;
  const header = await ranges.metadata(542, 600);
  assert.deepEqual(header, bytes.slice(542, 600));
  assert.equal(header.buffer.byteLength, header.length);
  assert.notEqual(header.buffer, bytes.buffer);
  header.fill(0);
  assert.deepEqual(await ranges.metadata(542, 600), bytes.slice(542, 600));
  assert.equal(reads, before);
  const openedHeader = bytes.slice(542, 600);
  bytes.fill(255, 542, 600);
  assert.deepEqual(await ranges.metadata(542, 600), openedHeader);
  for await (const payload of ranges.stream(542, 58)) assert.deepEqual(payload, bytes.slice(542, 600));
  assert.ok(reads > before, "payloads must use retained-storage checks");
  const afterPayload = reads;
  assert.deepEqual(await ranges.metadata(1020, 1060), bytes.slice(1020, 1060));
  assert.ok(reads > afterPayload, "a partially cached span must read storage");
  for (const [start, end] of [[-1, 4], [2, 1], [0.5, 4], [0, 20001]])
    await assert.rejects(ranges.metadata(start!, end!), /truncated range/);
  controller.abort(false);
  await assert.rejects(ranges.metadata(542, 600), reason => reason === false);
});
