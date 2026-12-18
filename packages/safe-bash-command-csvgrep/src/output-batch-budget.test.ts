import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { CommandContext, InvocationCleanup } from "safe-bash-contracts/command";
import { CsvBudget } from "safe-bash-csv-engine";
import { csvgrep } from "./index.js";
import { nativeSource } from "./test-filesystem.js";

function observeAllocations(t: TestContext) {
  let accounting: (() => CsvBudget["accounting"]) | undefined;
  let reservation = 0;
  let allocated = 0;
  const allocations: { size: number; reservation: number; retained: number; allocated: number }[] = [];
  const charge = CsvBudget.prototype.charge;
  t.mock.method(CsvBudget.prototype, "charge", function (this: CsvBudget, ...args: Parameters<typeof charge>) {
    accounting = () => this.accounting;
    const result = charge.apply(this, args);
    reservation = args[0] === "retainedBytes" ? args[1] : 0;
    return result;
  });
  const record = (size: number): void => {
    allocated += size;
    allocations.push({ size, reservation, retained: accounting?.().retainedBytes ?? 0, allocated });
    reservation = 0;
  };
  const bytes = Uint8Array;
  t.mock.method(globalThis, "Uint8Array", new Proxy(bytes, {
    construct(target, args) {
      if (typeof args[0] === "number" && args[0] > 0) record(args[0]);
      return Reflect.construct(target, args);
    }
  }));
  const slice = bytes.prototype.slice;
  t.mock.method(bytes.prototype, "slice", function (this: Uint8Array, ...args: Parameters<typeof slice>) {
    const result = slice.apply(this, args);
    record(result.byteLength);
    return result;
  });
  const encode = TextEncoder.prototype.encode;
  t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, text: string) {
    const result = encode.call(this, text);
    allocated += result.byteLength;
    return result;
  });
  return { allocations, accounting: () => accounting?.(), allocated: () => allocated };
}

async function fixture(input: string, failAt = Infinity) {
  const bytes = new TextEncoder().encode(input);
  const chunks: Uint8Array[] = [];
  const cleanups: InvocationCleanup[] = [];
  const failure = new Error("output failed");
  let closed = 0;
  const context: CommandContext = {
    command: "csvgrep", args: ["-cx", "-ma"], cwd: "/vfs", env: {},
    fs: await nativeSource([], () => (async function* () {})()),
    signal: new AbortController().signal,
    stdin: (async function* () { try { yield bytes; } finally { closed++; } })(),
    stdout: { async write(chunk) {
      chunks.push(chunk);
      if (chunks.length === failAt) throw failure;
    } },
    stderr: { async write() {} },
    registerCleanup(cleanup) { cleanups.push(cleanup); }
  };
  return { context, chunks, cleanups, failure, closed: () => closed };
}

for (const retainedBytes of [0, 1]) test(`no output allocation with retainedBytes=${retainedBytes}`, async t => {
  const f = await fixture("x\na\n");
  const observed = observeAllocations(t);
  const result = await csvgrep(f.context, undefined, { limits: { retainedBytes } });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(observed.allocations, []);
  assert.equal(result.accounting.peakRetainedBytes, 0);
  assert.equal(result.accounting.retainedBytes, 0);
  assert.equal(f.chunks.length, 0);
});

test("short output does not allocate a batch", async t => {
  const f = await fixture("x\na\n");
  const observed = observeAllocations(t);
  const result = await csvgrep(f.context, undefined, { limits: { retainedBytes: 4096 } });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(observed.allocations, []);
  assert.equal(Buffer.concat(f.chunks).toString(), "x\na\n");
});

test("insufficient batch allowance rejects before allocating staging storage", async t => {
  const f = await fixture("x\na\na\n");
  const observed = observeAllocations(t);
  const result = await csvgrep(f.context, undefined, { limits: { retainedBytes: 4096 } });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(observed.allocations, []);
  assert.equal(Buffer.concat(f.chunks).toString(), "x\na\n");
  assert.ok(result.accounting.peakRetainedBytes <= 4096);
  assert.equal(result.accounting.retainedBytes, 0);
});

for (const failAt of [Infinity, 3, 4]) test(`batched output reserves storage before allocation, sink failure at ${failAt}`, async t => {
  const input = "x\n" + Array.from({ length: 300 }, (_, i) => `a${String(i).padStart(3, "0")}${"z".repeat(60)}\n`).join("");
  const f = await fixture(input, failAt);
  const observed = observeAllocations(t);
  const retainedBytes = 8 * 1024 * 1024;
  if (failAt === Infinity) {
    const result = await csvgrep(f.context, undefined, { limits: { retainedBytes } });
    assert.equal(result.exitCode, 0);
    assert.equal(result.accounting.retainedBytes, 0);
    assert.equal(result.accounting.outputBytes, Buffer.byteLength(input));
    assert.equal(Buffer.concat(f.chunks).toString(), input);
    assert.equal(f.chunks.length, 4);
    assert.ok(result.accounting.peakRetainedBytes <= retainedBytes);
  } else {
    await assert.rejects(csvgrep(f.context, undefined, { limits: { retainedBytes } }), error => error === f.failure);
    assert.equal(f.chunks.length, failAt);
    assert.equal(Buffer.concat(f.chunks).toString(), input.slice(0, f.chunks.reduce((n, chunk) => n + chunk.length, 0)));
  }
  assert.ok(observed.allocations.length > 0);
  for (const allocation of observed.allocations) {
    assert.ok(allocation.reservation >= allocation.size, JSON.stringify(allocation));
    assert.ok(allocation.retained >= allocation.allocated, JSON.stringify(allocation));
    assert.ok(allocation.retained <= retainedBytes);
  }
  const accounting = observed.accounting()!;
  assert.equal(accounting.retainedBytes, 0);
  assert.ok(accounting.peakRetainedBytes >= observed.allocated());
  for (const cleanup of f.cleanups) {
    const first = cleanup();
    assert.equal(cleanup(), first);
    await first;
  }
  assert.equal(f.closed(), 1);
});
