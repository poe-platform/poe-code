import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createArchiveScratchFactory } from "./commands/archive/scratch.js";
import { settings, type ArchiveLimits } from "./commands/archive/internal.js";

function fixture(limits: Partial<ArchiveLimits> = {}) {
  const memory = createMemoryFuseFileSystem();
  const counts = { anonymous: 0, writes: 0, reads: 0, live: 0 };
  const fs: FuseFileSystem = { ...memory,
    async createAnonymous(...args) { const file = await memory.createAnonymous!(...args); counts.anonymous++; counts.live++; return file; },
    async write(...args) { counts.writes++; return memory.write!(...args); },
    async read(...args) { counts.reads++; return memory.read(...args); },
    async release(...args) { await memory.release(...args); counts.live--; },
  };
  const controller = new AbortController();
  const context: CommandContext = { fs, signal: controller.signal, command: "zip", args: [], cwd: "/", env: {},
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  const factory = createArchiveScratchFactory({ context, limits: settings({ limits }), async operation(action) { return action(); } }, "/");
  return { memory, fs, counts, controller, factory };
}

test("small scratch runs own their bytes, seal ranges and release without backing I/O", async () => {
  const { memory, counts, factory } = fixture();
  try {
    const spool = await factory();
    const input = new Uint8Array(2050).fill(7);
    await spool.append(input);
    input.fill(9);
    const source = await spool.finish();
    assert.equal(source.size, 2050);
    const bytes = await source.read(1000, 1050);
    assert.deepEqual(bytes, new Uint8Array(1050).fill(7));
    bytes.fill(11);
    assert.deepEqual(await source.read(1000, 1050), new Uint8Array(1050).fill(7));
    assert.deepEqual(await source.read(2050, 10), new Uint8Array());
    for (const [offset, length] of [[-1, 1], [2051, 1], [0, -1], [0.5, 1], [0, Infinity]]) {
      await assert.rejects(source.read(offset!, length!), /invalid scratch range/);
    }
    await assert.rejects(spool.finish(), /sealed/);
    await assert.rejects(spool.append(Uint8Array.of(1)), /sealed/);
    await spool.close();
    await assert.rejects(source.read(0, 1), /closed/);
    assert.deepEqual(counts, { anonymous: 0, writes: 0, reads: 0, live: 0 });
  } finally { await factory.close(); await memory.destroy(); }
});

for (const limits of [{ maxBufferedFileBytes: 4 }, { maxInputMemoryBytes: 8 }]) {
  test(`scratch shares its memory budget across live runs and reclaims closed pages: ${JSON.stringify(limits)}`, async () => {
    const { memory, counts, factory } = fixture(limits);
    try {
      const first = await factory(), second = await factory();
      await first.append(Uint8Array.of(1, 2, 3));
      const retained = await first.finish();
      await second.append(Uint8Array.of(4, 5));
      assert.equal(counts.anonymous, 1, "the second live run must spill");
      assert.deepEqual(await retained.read(0, 3), Uint8Array.of(1, 2, 3));
      assert.deepEqual(await (await second.finish()).read(0, 2), Uint8Array.of(4, 5));
      await first.close();
      const third = await factory();
      await third.append(Uint8Array.of(6, 7, 8, 9));
      assert.equal(counts.anonymous, 1, "closed pages are reusable");
      assert.deepEqual(await (await third.finish()).read(0, 4), Uint8Array.of(6, 7, 8, 9));
      await factory.close();
      assert.equal(counts.live, 0);
    } finally { await factory.close(); await memory.destroy(); }
  });
}

test("scratch spills buffered prefixes in order and handles short writes", async () => {
  const { memory, fs, counts, factory } = fixture({ maxBufferedFileBytes: 1024 });
  let largest = 0;
  fs.write = async (ino, fh, offset, bytes, options) => {
    largest = Math.max(largest, bytes.length);
    return memory.write!(ino, fh, offset, bytes.subarray(0, 73), options);
  };
  try {
    const spool = await factory();
    await Promise.all([spool.append(new Uint8Array(1000).fill(1)), spool.append(new Uint8Array(1050).fill(2))]);
    const source = await spool.finish();
    assert.equal(counts.anonymous, 1);
    assert.deepEqual(await source.read(990, 30), Uint8Array.from([...new Uint8Array(10).fill(1), ...new Uint8Array(20).fill(2)]));
    assert.equal(source.size, 2050);
    assert.ok(largest <= 65536);
  } finally { await factory.close(); assert.equal(counts.live, 0); await memory.destroy(); }
});

for (const limits of [{}, { maxInputMemoryBytes: 1 }]) test(`scratch always has a finite spill threshold: ${JSON.stringify(limits)}`, async () => {
  const { memory, counts, factory } = fixture(limits);
  try {
    const spool = await factory();
    await spool.append(new Uint8Array(65537).fill(13));
    const source = await spool.finish();
    assert.equal(counts.anonymous, 1);
    assert.deepEqual(await source.read(65536, 1), Uint8Array.of(13));
  } finally { await factory.close(); assert.equal(counts.live, 0); await memory.destroy(); }
});

test("buffered scratch cancellation rejects further access and drains factory cleanup", async () => {
  const { memory, counts, controller, factory } = fixture();
  try {
    const spool = await factory();
    await spool.append(Uint8Array.of(1));
    const source = await spool.finish();
    controller.abort(new Error("cancelled"));
    await assert.rejects(source.read(0, 1), /cancelled/);
    await assert.rejects(factory(), /cancelled/);
    await factory.close();
    assert.equal(counts.live, 0);
    assert.equal(counts.anonymous, 0);
  } finally { await factory.close(); await memory.destroy(); }
});

test("scratch releases a failed spill and preserves the backing error", async () => {
  const { memory, fs, counts, factory } = fixture({ maxBufferedFileBytes: 4 });
  const failure = new Error("quota exceeded");
  fs.write = async () => { throw failure; };
  try {
    const spool = await factory();
    await spool.append(Uint8Array.of(1, 2, 3));
    await assert.rejects(spool.append(Uint8Array.of(4, 5)), error => error === failure);
    await factory.close();
    assert.equal(counts.live, 0);
  } finally { await factory.close(); await memory.destroy(); }
});
