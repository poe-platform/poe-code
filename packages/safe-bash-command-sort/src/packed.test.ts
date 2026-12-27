import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { type ByteSource, type CommandContext, toByteSource } from "safe-bash-contracts";
import { packedSort } from "./packed.js";
import { PackedRuns } from "./packed-runs.js";
import { SortRecord, SortStorage, defaultSortLimits } from "./records.js";
import { SortRuns } from "./runs.js";

function context(signal = new AbortController().signal): CommandContext {
  return {
    command: "sort", args: [], fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  };
}

for (const [delimiter, direction, unique, fragments] of [[10, 1, false, false], [0, -1, true, false], [10, 1, true, true]] as const) {
  test(`packed spill passes retain split records and duplicates: ${delimiter}/${direction}/${unique}/${fragments}`, async t => {
    const ctx = context();
    // A smaller internal storage budget exercises more than eight runs quickly.
    const resources = new SortStorage(ctx, { ...defaultSortLimits, memoryBytes: 128 * 1024, mergeFanIn: 2 });
    const rows = Array.from({ length: 1800 }, (_, i) => i % 19 ? String(i % 37).padEnd(101, "x") : "");
    const separator = String.fromCharCode(delimiter);
    const input = Buffer.from(rows.join(separator));
    const scratch = new Uint8Array(97);
    let closed = 0, balance = 0, records = 0, stores = 0;
    const admit = resources.admission.admit.bind(resources.admission), release = resources.admission.release.bind(resources.admission);
    t.mock.method(resources.admission, "admit", (length: number) => { records++; balance++; admit(length); });
    t.mock.method(resources.admission, "release", (length: number) => { balance--; release(length); });
    const acquire = resources.acquire.bind(resources);
    t.mock.method(resources, "acquire", () => { stores++; return acquire(); });
    t.mock.method(SortRecord.prototype, "read", () => { throw new Error("generic record read"); });
    const stdin = (async function* () {
      try {
        for (let offset = 0; offset < input.length; offset += scratch.length) {
          const part = input.subarray(offset, offset + scratch.length);
          scratch.set(part);
          yield scratch.subarray(0, part.length);
        }
      } finally { scratch.fill(255); closed++; }
    })();
    try {
      const result = await packedSort([stdin], delimiter, resources, new SortRuns(resources, () => 0), direction, unique, fragments, () => 0);
      assert.ok("output" in result);
      const output: Buffer[] = [];
      for await (const block of result.output) output.push(Buffer.from(block));
      const expected = (unique ? [...new Set(rows)] : [...rows]).sort();
      if (direction < 0) expected.reverse();
      assert.equal(Buffer.concat(output).toString(), expected.join(separator) + separator);
      assert.equal(records, rows.length);
      assert.equal(balance, 0);
      assert.equal(closed, 1);
      assert.ok(stores > 8);
    } finally { await resources.close(); }
  });
}

test("packed blocks handle offset zero, exact fills and one-byte padding", async t => {
  const resources = new SortStorage(context(), { ...defaultSortLimits, memoryBytes: 128 * 1024, mergeFanIn: 2 });
  const acquire = resources.acquire.bind(resources);
  t.mock.method(resources, "acquire", () => {
    const store = acquire();
    const allocate = store.allocate.bind(store), read = store.read.bind(store);
    // Present the same real storage with logical offsets starting at zero.
    t.mock.method(store, "allocate", (length: number) => allocate(length) - 8);
    t.mock.method(store, "read", (offset: number, length: number) => read(offset + 8, length));
    t.mock.method(store, "append", async (bytes: Uint8Array) => {
      const start = allocate(bytes.length);
      await store.write(start, bytes);
      return start - 8;
    });
    return store;
  });
  const runs = new PackedRuns(resources, 1);
  const rows = [Buffer.alloc(0), Buffer.alloc(16382, 97), Buffer.alloc(16381, 98), Buffer.alloc(16380, 99)];
  try {
    for (const row of rows) {
      const block = Buffer.alloc(16384, 255);
      block.writeUInt16LE(row.length);
      row.copy(block, 2);
      await runs.add(toByteSource(block));
    }
    const output: Buffer[] = [];
    for await (const block of runs.finish()) {
      for (let offset = 0; offset + 2 <= block.length;) {
        const length = block[offset]! + 256 * block[offset + 1]!;
        if (length === 65535) break;
        output.push(Buffer.from(block.subarray(offset + 2, offset + 2 + length)));
        offset += length + 2;
      }
    }
    assert.deepEqual(output, rows);
  } finally { await resources.close(); }
});

test("packed merge cancellation drains anonymous stores", async t => {
  const controller = new AbortController(), ctx = context(controller.signal);
  const resources = new SortStorage(ctx, { ...defaultSortLimits, memoryBytes: 128 * 1024, mergeFanIn: 2 });
  const opened = ctx.fs.createAnonymous = t.mock.fn(ctx.fs.createAnonymous!);
  const released = t.mock.method(ctx.fs, "release");
  const runs = new PackedRuns(resources, 1);
  const blocks = async function* (): ByteSource {
    const block = new Uint8Array(16384).fill(97);
    block[0] = 254; block[1] = 63;
    for (let i = 0; i < 4; i++) yield block;
  };
  try {
    await runs.add(blocks());
    assert.ok(opened.mock.callCount() > 0);
    const reason = new Error("cancel packed merge");
    const read = PagedStorage.prototype.read;
    t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, ...args: Parameters<typeof read>) {
      const bytes = await read.apply(this, args);
      controller.abort(reason);
      return bytes;
    });
    await assert.rejects(runs.add(blocks()), error => error === reason);
  } finally { await resources.close(); }
  assert.equal(released.mock.callCount(), opened.mock.callCount());
});

test("long-record fallback retains earlier packed runs and later operands", async () => {
  const resources = new SortStorage(context(), { ...defaultSortLimits, memoryBytes: 128 * 1024, mergeFanIn: 2 });
  const rows = Array.from({ length: 200 }, (_, i) => String(i % 13).padEnd(101, "x"));
  rows.push("a".repeat(3000), "z");
  const data = Buffer.from(rows.join("\n"));
  const input = (async function* () {
    for (let offset = 0; offset < data.length; offset += 97) yield data.subarray(offset, offset + 97);
  })();
  const compare = async (a: SortRecord, b: SortRecord) => Buffer.compare(await a.materialize(), await b.materialize());
  try {
    const result = await packedSort([input, toByteSource("b\na")], 10, resources, new SortRuns(resources, compare), 1, false, false, compare);
    assert.ok("records" in result);
    const output: Buffer[] = [];
    for await (const record of result.records) {
      output.push(Buffer.from(await record.materialize()));
      await record.close();
    }
    assert.deepEqual(output, [...rows, "b", "a"].sort().map(row => Buffer.from(row)));
  } finally { await resources.close(); }
});

for (const [memoryBytes, workPerByte] of [[16 * 1024 * 1024, 3], [128 * 1024, 8]] as const) {
  test(`packed comparisons charge inspected prefixes within ${memoryBytes} bytes of memory`, async t => {
    const resources = new SortStorage(context(), { ...defaultSortLimits, memoryBytes, mergeFanIn: 2 });
    const rows = Array.from({ length: 512 }, (_, i) => i.toString(16).padStart(3, "0").padEnd(128, "x"));
    const input = Buffer.from([...rows].reverse().join("\n") + "\n");
    let charged = 0;
    const charge = resources.work.charge.bind(resources.work);
    t.mock.method(resources.work, "charge", (units = 1) => { charged += units; return charge(units); });
    try {
      const result = await packedSort([toByteSource(input)], 10, resources, new SortRuns(resources, () => 0), 1, false, false, () => 0);
      assert.ok("output" in result);
      const output: Buffer[] = [];
      for await (const block of result.output) output.push(Buffer.from(block));
      assert.equal(Buffer.concat(output).toString(), rows.join("\n") + "\n");
      // Input and output still cost their full lengths. Comparisons only inspect
      // three-byte keys; unread 125-byte suffixes must not schedule extra work.
      assert.ok(charged >= 2 * input.length);
      assert.ok(charged < workPerByte * input.length, `${charged} work units for ${input.length} bytes`);
    } finally { await resources.close(); }
  });
}

test("packed equal prefixes retain full comparison work", async t => {
  const resources = new SortStorage(context(), defaultSortLimits);
  const row = "x".repeat(16 * 1024 - 2);
  const input = Buffer.from((row + "\n").repeat(16));
  let charged = 0;
  const charge = resources.work.charge.bind(resources.work);
  t.mock.method(resources.work, "charge", (units = 1) => { charged += units; return charge(units); });
  try {
    const result = await packedSort([toByteSource(input)], 10, resources, new SortRuns(resources, () => 0), 1, true, false, () => 0);
    assert.ok("output" in result);
    const output: Buffer[] = [];
    for await (const block of result.output) output.push(Buffer.from(block));
    assert.equal(Buffer.concat(output).toString(), row + "\n");
    assert.ok(charged > 4 * input.length, "equal prefixes still charge every inspected byte");
  } finally { await resources.close(); }
});

test("packed prefix comparisons yield to scheduled cancellation after input closes", async () => {
  const controller = new AbortController(), reason = new Error("cancel prefix sort");
  const resources = new SortStorage(context(controller.signal), defaultSortLimits);
  const rows = Array.from({ length: 512 }, (_, i) => i.toString(16).padStart(3, "0").padEnd(128, "x"));
  const input = (async function* (): ByteSource {
    yield Buffer.from(rows.reverse().join("\n") + "\n");
    setImmediate(() => controller.abort(reason));
  })();
  try {
    await assert.rejects(
      packedSort([input], 10, resources, new SortRuns(resources, () => 0), 1, false, false, () => 0),
      error => error === reason,
    );
  } finally { await resources.close(); }
});
