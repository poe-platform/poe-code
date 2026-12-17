import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { ArchiveMetadataMap } from "./commands/archive/metadata.js";
import { createArchiveScratchFactory } from "./commands/archive/scratch.js";
import { settings, type ArchiveLimits } from "./commands/archive/internal.js";

function fixture(t: test.TestContext, limits: Partial<ArchiveLimits> = {}, fsLimit = Infinity, known = true) {
  const memory = createMemoryFuseFileSystem();
  const controller = new AbortController();
  let operations = 0, fsOperations = 0;
  let failureAt = Infinity;
  const failure = new Error("filesystem operation limit exceeded");
  const fs = scopeFuseFileSystem(memory, () => { if (++fsOperations > failureAt) throw failure; }, controller.signal);
  // Input admission spreads the shell context but retains its owning frame.
  const context: CommandContext = { fs, signal: controller.signal, command: "zip", args: [], cwd: "/", env: {},
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    ...(known ? { _self: { _hasInfiniteFsOpsLimit: fsLimit === Infinity } } : {}),
  };
  const factory = createArchiveScratchFactory({ context, limits: settings({ limits }), async operation(action) {
    if (++operations > (limits.maxPatternSteps ?? Infinity)) throw new Error("filesystem work limit exceeded");
    return action();
  } }, "/");
  const map = new ArchiveMetadataMap<{ number: number }>(factory, controller.signal, 8);
  t.after(async () => { await map.close(); await factory.close(); await fs.destroy(); await memory.destroy(); });
  return { map, factory, controller, failure, get operations() { return operations; }, get fsOperations() { return fsOperations; },
    failNextFsOperation() { failureAt = fsOperations; } };
}

async function fill(map: ArchiveMetadataMap<{ number: number }>, count = 32, prefix = "") {
  for (let number = 0; number < count; number++) await map.set(prefix + String(number).padStart(4, "0"), { number });
}

test("immutable metadata searches reuse short keys but read exact records afresh", async t => {
  const f = fixture(t);
  await fill(f.map);
  await f.map.has("0000!");
  const before = f.operations;
  assert.equal(await f.map.has("0000!"), false);
  assert.equal(f.operations - before, 0, "warm nonmatching probes should not read records");
  const value = await f.map.get("0000");
  assert.deepEqual(value, { number: 0 });
  value!.number = 99;
  const hit = f.operations;
  assert.deepEqual(await f.map.get("0000"), { number: 0 });
  assert.equal(f.operations - hit, 2, "an exact hit still reads its index and record");
});

for (const length of [64, 65]) test(`metadata search key length ${length}`, async t => {
  const f = fixture(t);
  const prefix = "x".repeat(length - 4);
  await fill(f.map, 8, prefix);
  await f.map.has(prefix + "0000!");
  const before = f.operations;
  await f.map.has(prefix + "0000!");
  assert.equal(f.operations - before, length === 64 ? 0 : 8);
});

for (const limits of [{ maxPatternSteps: 100000 }, { maxInputMemoryBytes: 4096 }, { maxBufferedFileBytes: 1024 }]) {
  test(`finite archive budgets keep all metadata reads: ${JSON.stringify(limits)}`, async t => {
    const f = fixture(t, limits);
    await fill(f.map);
    const before = f.operations;
    await f.map.has("0000!");
    const cold = f.operations - before;
    const warm = f.operations;
    await f.map.has("0000!");
    assert.ok(cold > 2);
    assert.equal(f.operations - warm, cold);
  });
}

for (const known of [true, false]) test(`finite or unknown filesystem accounting preserves reads and failures: known=${known}`, async t => {
  const f = fixture(t, { chunkSize: 512 }, 100000, known);
  await fill(f.map);
  await f.map.has("0000!");
  const before = f.fsOperations;
  await f.map.has("0000!");
  assert.ok(f.fsOperations > before);
  f.failNextFsOperation();
  await assert.rejects(f.map.has("0000!"), error => error === f.failure);
});

test("cached metadata preserves replacement, deletion, reinsertion and merged order", async t => {
  const f = fixture(t);
  const expected = new Map<string, { number: number }>();
  for (let number = 0; number < 96; number++) {
    const key = String(number % 37).padStart(4, "0");
    await f.map.set(key, { number }); expected.set(key, { number });
    if (number % 5 === 0) { assert.equal(await f.map.delete(key), expected.delete(key)); }
    assert.deepEqual(await f.map.get(key), expected.get(key));
  }
  assert.equal(f.map.size, expected.size);
  const entries = [], sorted = [];
  for await (const entry of f.map.entries()) entries.push(entry);
  for await (const entry of f.map.sortedEntries()) sorted.push(entry);
  assert.deepEqual(entries, [...expected]);
  assert.deepEqual(sorted, [...expected].sort(([a], [b]) => a.localeCompare(b)));
  await f.map.close();
  await f.map.set("0000", { number: 123 });
  assert.deepEqual(await f.map.get("0000"), { number: 123 });
});

for (const close of [false, true]) test(`cached misses respect ${close ? "factory close" : "cancellation"}`, async t => {
  const f = fixture(t);
  await fill(f.map);
  await f.map.has("0000!");
  if (close) await f.factory.close();
  else f.controller.abort(new Error("cancelled"));
  await assert.rejects(f.map.has("0000!"), close ? /closed/ : /cancelled/);
});

test("each immutable run retains at most 256 search keys and retires its storage", async () => {
  const { metadataKeyCacheSignals } = await import("./commands/archive/metadata-types.js");
  const signal = new AbortController().signal;
  const reads = new Set<number>();
  let spools = 0, live = 0;
  const factory = async () => {
    const index = spools++ % 2 === 1;
    let bytes = new Uint8Array();
    const chunks: Uint8Array[] = [];
    let closed = false;
    live++;
    return {
      async append(chunk: Uint8Array) { chunks.push(chunk.slice()); },
      async finish() {
        bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        chunks.length = 0;
        return { size: bytes.length, async read(offset: number, length: number) {
        assert.equal(closed, false);
        if (index) reads.add(offset / 16);
        return bytes.slice(offset, offset + length);
      } }; },
      async close() { if (!closed) { live--; closed = true; bytes = new Uint8Array(); chunks.length = 0; } },
    };
  };
  metadataKeyCacheSignals.set(factory, signal);
  const map = new ArchiveMetadataMap<number>(factory, signal);
  try {
    for (let number = 0; number < 512; number++) await map.set(String(number).padStart(4, "0"), number);
    // Every gap visits its neighboring ordinal without fetching an exact hit.
    for (let number = 0; number < 512; number++) assert.equal(await map.has(String(number).padStart(4, "0") + "!"), false);
    reads.clear();
    for (let number = 0; number < 512; number++) assert.equal(await map.has(String(number).padStart(4, "0") + "!"), false);
    assert.equal(reads.size, 256, "the other half of the run must still be read");
  } finally { await map.close(); }
  assert.equal(live, 0);
  const next = new ArchiveMetadataMap<number>(factory, signal);
  try {
    for (let number = 0; number < 64; number++) await next.set(String(number).padStart(4, "0"), number + 1000);
    assert.equal(await next.get("0000"), 1000);
  } finally { await next.close(); }
  assert.equal(live, 0);
});
