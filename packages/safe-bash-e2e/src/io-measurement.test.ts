import assert from "node:assert/strict";
import { test } from "node:test";
import { measureFilesystem } from "./io-measurement.js";

test("counts actual transferred bytes, short reads, EOF, failures and repeated ranges", async () => {
  const inode = {}, handle = {}, failure = new Error("read failed");
  const fs = {
    async read(_inode: object, _handle: object, offset: bigint, size: number) {
      if (offset === 99n) throw failure;
      return new Uint8Array(offset >= 4n ? 0 : Math.min(size, 4 - Number(offset)));
    },
    async write(_inode: object, _handle: object, _offset: bigint, _bytes: Uint8Array) { return 2; },
    async getattr() { return { size: 4n }; },
  };
  const meter = measureFilesystem(fs);
  await fs.read(inode, handle, 0n, 10);
  await fs.read(inode, handle, 0n, 10);
  await fs.read(inode, handle, 4n, 10);
  await assert.rejects(fs.read(inode, handle, 99n, 10), error => error === failure);
  await fs.write(inode, handle, 0n, new Uint8Array(8));
  await fs.getattr();
  const report = meter.snapshot();
  assert.equal(report.calls, 6);
  assert.equal(report.failures, 1);
  assert.equal(report.readBytes, 8);
  assert.equal(report.writeBytes, 2);
  assert.equal(report.operations.read.requestedBytes, 40);
  assert.equal(report.operations.read.emptyReads, 1);
  assert.equal(report.operations.read.smallReads, 2);
  assert.equal(report.repeatedReadRanges, 1);
  assert.equal(report.operations.write.requestedBytes, 8);
  assert.equal(report.operations.getattr.calls, 1);
  meter.restore();
});

test("preserves object identity, receiver, optional methods, and method descriptors", async () => {
  const bytes = Uint8Array.of(7);
  const fs = { root: {}, readAll: undefined, async read() { assert.equal(this, fs); return bytes; } };
  const descriptor = Object.getOwnPropertyDescriptor(fs, "read");
  const meter = measureFilesystem(fs);
  assert.equal(fs.readAll, undefined);
  assert.equal(await fs.read(), bytes);
  const snapshot = meter.snapshot();
  snapshot.operations.read.calls = 100;
  assert.equal(meter.snapshot().operations.read.calls, 1);
  meter.restore();
  meter.restore();
  assert.deepEqual(Object.getOwnPropertyDescriptor(fs, "read"), descriptor);
  await fs.read();
  assert.equal(meter.snapshot().calls, 1);
});

test("reports overlapping operations without adding inclusive time to wall time", async () => {
  let now = 0;
  const pending: Array<() => void> = [];
  const fs = { async getattr() { await new Promise<void>(resolve => pending.push(resolve)); } };
  const meter = measureFilesystem(fs, { now: () => now });
  const first = fs.getattr();
  now = 3;
  const second = fs.getattr();
  now = 10;
  for (const finish of pending) finish();
  await Promise.all([first, second]);
  const report = meter.snapshot();
  assert.equal(report.maxInFlight, 2);
  assert.equal(report.inFlight, 0);
  assert.equal(report.elapsedMs, 10);
  assert.equal(report.operations.getattr.elapsedMs, 17);
  meter.restore();
});

test("latency injection delays each admitted call and preserves thrown error identity", async () => {
  const sleeps: number[] = [];
  const failure = new Error("sync error");
  const fs = { async getattr() { return 1; }, read() { throw failure; } };
  const meter = measureFilesystem(fs, { latencyMs: 5, sleep: async ms => { sleeps.push(ms); } });
  assert.equal(await fs.getattr(), 1);
  await assert.rejects(async () => fs.read(), error => error === failure);
  assert.deepEqual(sleeps, [5, 5]);
  assert.equal(meter.snapshot().failures, 1);
  meter.restore();
  assert.throws(() => fs.read(), error => error === failure);
  assert.throws(() => measureFilesystem(fs, { latencyMs: -1 }), RangeError);
});

test("bounds range retention while keeping aggregate counts complete", async () => {
  const inode = {}, handle = {};
  const fs = { async read(_ino: object, _fh: object, _offset: bigint, _size: number) { return Uint8Array.of(1); } };
  const meter = measureFilesystem(fs);
  for (let offset = 0; offset < 10001; offset++) await fs.read(inode, handle, BigInt(offset), 1);
  const report = meter.snapshot();
  assert.equal(report.calls, 10001);
  assert.equal(report.readBytes, 10001);
  assert.equal(report.readRanges.length, 10000);
  assert.equal(report.readRangesTruncated, true);
  meter.restore();
});

test("uses the filesystem append receipt rather than the supplied buffer size", async () => {
  const fs = { async append(_ino: object, _fh: object, _bytes: Uint8Array) { return { count: 3, position: 10n }; } };
  const meter = measureFilesystem(fs);
  assert.deepEqual(await fs.append({}, {}, new Uint8Array(8)), { count: 3, position: 10n });
  assert.equal(meter.snapshot().writeBytes, 3);
  assert.equal(meter.snapshot().operations.append.requestedBytes, 8);
  meter.restore();
});

test("separates named input traffic from anonymous scratch traffic", async () => {
  const input = {}, scratch = {}, root = {}, handle = {};
  const fs = {
    root,
    async lookup(_parent: object, _name: Uint8Array) { return { ino: input }; },
    async createAnonymous(_parent: object, _mode: number) { return { ino: scratch, fh: handle }; },
    async read(_ino: object, _fh: object, _offset: bigint, size: number) { return new Uint8Array(size); },
    async write(_ino: object, _fh: object, _offset: bigint, bytes: Uint8Array) { return bytes.length; },
  };
  const meter = measureFilesystem(fs);
  await fs.lookup(root, new TextEncoder().encode("report.pdf"));
  await fs.createAnonymous(root, 0o600);
  await fs.read(input, handle, 0n, 4);
  await fs.write(scratch, handle, 0n, new Uint8Array(12));
  await fs.read(scratch, handle, 0n, 12);
  const files = meter.snapshot().files;
  assert.equal(files.find(file => file.openedAs === "/report.pdf")?.readBytes, 4);
  const spilled = files.find(file => file.anonymous);
  assert.equal(spilled?.writeBytes, 12);
  assert.equal(spilled?.readBytes, 12);
  assert.equal(spilled?.readCalls, 1);
  meter.restore();
});

test("measures publication chunks lazily, including bytes consumed before failure", async () => {
  let acquired = 0;
  const failure = new Error("publication failed");
  const source = { async *[Symbol.asyncIterator]() { acquired++; yield new Uint8Array(3); yield new Uint8Array(5); } };
  const fs = {
    async publish(_parent: object, _name: Uint8Array, stream: AsyncIterable<Uint8Array>, accept: boolean) {
      if (!accept) throw failure;
      for await (const chunk of stream) { assert.equal(chunk.length, 3); throw failure; }
    },
  };
  const meter = measureFilesystem(fs);
  await assert.rejects(fs.publish({}, new Uint8Array(), source, false), error => error === failure);
  assert.equal(acquired, 0);
  await assert.rejects(fs.publish({}, new Uint8Array(), source, true), error => error === failure);
  assert.equal(acquired, 1);
  assert.equal(meter.snapshot().writeBytes, 3);
  assert.equal(meter.snapshot().operations.publish.transferredBytes, 3);
  assert.equal(meter.snapshot().operations.publish.failures, 2);
  meter.restore();
});

test("instruments inherited methods and restores the original prototype lookup", async () => {
  class Filesystem {
    value = 3;
    async getattr() { return this.value; }
  }
  const fs = new Filesystem();
  const meter = measureFilesystem(fs);
  assert.equal(await fs.getattr(), 3);
  assert.equal(meter.snapshot().calls, 1);
  meter.restore();
  assert.equal(Object.hasOwn(fs, "getattr"), false);
  assert.equal(await fs.getattr(), 3);
});

test("bounds file attribution without losing aggregate transfers", async () => {
  const fs = { async read(_ino: object, _fh: object, _offset: bigint, _size: number) { return Uint8Array.of(1); } };
  const meter = measureFilesystem(fs);
  for (let index = 0; index < 10001; index++) await fs.read({}, {}, 0n, 1);
  const report = meter.snapshot();
  assert.equal(report.files.length, 10000);
  assert.equal(report.filesTruncated, true);
  assert.equal(report.readBytes, 10001);
  assert.equal(report.operations.read.transferredBytes, 10001);
  assert.equal(report.calls, 10001);
  meter.restore();
});

test("restores a shadowed nonconfigurable prototype method", async () => {
  const prototype = {};
  const original = async () => 7;
  Object.defineProperty(prototype, "getattr", { value: original, writable: true, configurable: false });
  const fs = Object.create(prototype) as { getattr(): Promise<number> };
  const meter = measureFilesystem(fs);
  assert.equal(await fs.getattr(), 7);
  assert.equal(meter.snapshot().calls, 1);
  meter.restore();
  assert.equal(Object.hasOwn(fs, "getattr"), false);
  assert.equal(fs.getattr, original);
});

test("rejects unsupported descriptors before replacing any methods", () => {
  const fs = { read: async () => new Uint8Array(), getattr: async () => 1 };
  const original = fs.read;
  Object.defineProperty(fs, "getattr", { writable: false, configurable: false });
  assert.throws(() => measureFilesystem(fs), TypeError);
  assert.equal(fs.read, original);
});
