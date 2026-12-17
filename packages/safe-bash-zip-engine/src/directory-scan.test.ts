import assert from "node:assert/strict";
import test from "node:test";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { readZipArchive } from "./zip-format.js";
import { ZipRanges } from "./zip/ranges.js";

function emptyArchive(commentLength: number): Uint8Array {
  const bytes = new Uint8Array(22 + commentLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(20, commentLength, true);
  return bytes;
}

test("ZIP maximum-comment scan allocates numeric views per window, not per byte", async t => {
  const bytes = emptyArchive(65535);
  const view = t.mock.method(ZipRanges.prototype, "view");
  const archive = await readZipArchive(bytes, settings({}), new AbortController().signal);
  assert.equal(archive.entries.length, 0);
  assert.deepEqual(archive.comment, bytes.subarray(22));
  assert.ok(view.mock.callCount() < 100, `allocated ${view.mock.callCount()} numeric views`);
});

test("ZIP directory scan preserves cancellation during a suspended source read", async () => {
  const controller = new AbortController();
  const bytes = emptyArchive(65535);
  let start!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const pending = new Promise<void>(resolve => { resume = resolve; });
  let reads = 0;
  const result = readZipArchive({ size: bytes.length, async read(offset, length) {
    reads++;
    start();
    await pending;
    return bytes.slice(offset, offset + length);
  } }, settings({}), controller.signal);
  const rejected = assert.rejects(result, reason => reason === false);
  await started;
  controller.abort(false);
  resume();
  await rejected;
  assert.equal(reads, 1);
});

test("ZIP cached directory scan checks cancellation between offsets", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel cached scan");
  const check = controller.signal.throwIfAborted.bind(controller.signal);
  let checks = 0, reads = 0;
  t.mock.method(controller.signal, "throwIfAborted", () => {
    if (++checks === 100) controller.abort(reason);
    check();
  });
  const bytes = emptyArchive(65535);
  await assert.rejects(readZipArchive({ size: bytes.length, async read(offset, length) {
    reads++;
    return bytes.slice(offset, offset + length);
  } }, settings({}), controller.signal), error => error === reason);
  assert.equal(reads, 1);
});

for (const [chunkSize, expected] of [
  [512, [[1024, 76], [512, 512], [1024, 8], [0, 512], [512, 8], [22, 512], [534, 512], [1046, 54]]],
  [513, [[1026, 74], [513, 513], [1026, 8], [0, 513], [513, 8], [22, 513], [535, 513], [1048, 52]]],
  [1000, [[1000, 100], [0, 1000], [1000, 8], [22, 1000], [1022, 78]]],
  [4096, [[0, 1100], [22, 1078]]],
  [65536, [[0, 1100], [22, 1078]]],
] as const) test(`ZIP false end signatures preserve ordered overlapping reads, chunkSize=${chunkSize}`, async () => {
  const bytes = emptyArchive(1078);
  const view = new DataView(bytes.buffer);
  for (const offset of [509, 999]) view.setUint32(offset, 0x06054b50, true);
  const reads: number[][] = [];
  const archive = await readZipArchive({ size: bytes.length, async read(offset, length) {
    reads.push([offset, length]);
    return bytes.slice(offset, offset + length);
  } }, { ...settings({}), chunkSize }, new AbortController().signal);
  assert.equal(archive.entries.length, 0);
  assert.deepEqual(archive.comment, bytes.subarray(22));
  assert.deepEqual(reads, expected);
});
