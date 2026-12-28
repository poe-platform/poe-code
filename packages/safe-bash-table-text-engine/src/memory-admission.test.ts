import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { type CommandContext, type ByteSource } from "safe-bash-contracts";
import { command, Inputs, settings, type TableTextLimits } from "./table-text/internal.js";

function ledger(maximum = Infinity) {
  let live = 0, peak = 0;
  const requests: number[] = [];
  return {
    get live() { return live; }, get peak() { return peak; }, requests,
    reserve(size: number) {
      requests.push(size);
      if (live + size > maximum) throw new Error("memory denied");
      live += size; peak = Math.max(peak, live);
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= size; };
    },
  };
}

function fixture(chunks: readonly Uint8Array[], maximum = Infinity) {
  const memoryBudget = ledger(maximum), controller = new AbortController();
  let reads = 0;
  const output: number[] = [];
  const context: CommandContext = {
    command: "paste", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: { async *[Symbol.asyncIterator]() { for (const chunk of chunks) { reads++; yield chunk; } } },
    stdout: { async write(bytes) { output.push(...bytes); } }, stderr: { async write() {} },
    signal: controller.signal, memoryBudget,
  };
  return { context, memoryBudget, controller, output, get reads() { return reads; } };
}

async function echo(context: CommandContext, limits: Partial<TableTextLimits> = {}) {
  return command("paste", settings({ limits }), async (context, budget) => {
    const inputs = new Inputs(context, budget, 10);
    try {
      const reader = await inputs.open("-");
      while (true) {
        const row = await reader.next();
        if (row === undefined) break;
        await budget.output([row, Uint8Array.of(10)]);
        // Older handlers remain valid: the command scope owns unreleased rows.
      }
      return { exitCode: 0 };
    } finally { await inputs.close(); }
  }).execute(context);
}

test("deny-all memory admission stops before reading input or writing output", async () => {
  const run = fixture([Uint8Array.of(97), Uint8Array.of(98, 10)], 0);
  assert.equal((await echo(run.context)).exitCode, 1);
  assert.deepEqual(run.memoryBudget.requests, [16384]);
  assert.equal(run.reads, 0);
  assert.deepEqual(run.output, []);
  assert.equal(run.memoryBudget.live, 0);
});

for (const chunks of [[Uint8Array.of(97, 98, 10)], [Uint8Array.of(97), Uint8Array.of(98, 10)]]) {
  test(`admit ${chunks.length}-chunk rows and first-output overlap`, async () => {
    const run = fixture(chunks, 16384 + 3 + (chunks.length === 2 ? 2 : 0) + 3);
    const context = { ...run.context, stdout: { async write(bytes: Uint8Array) {
      assert.deepEqual([...bytes], [97, 98, 10]);
      assert.ok(run.memoryBudget.live >= 16384 + 3 + 3);
    } } };
    assert.equal((await echo(context)).exitCode, 0);
    assert.equal(run.memoryBudget.live, 0);
    assert.ok(run.memoryBudget.requests.includes(3));
    if (chunks.length === 2) assert.ok(run.memoryBudget.requests.includes(2));
  });
}

for (const failure of ["record", "input", "output", "source", "sink", "abort", "reservation"] as const) {
  test(`memory retires after ${failure} failure`, async () => {
    const run = fixture([Uint8Array.of(97), Uint8Array.of(98, 10)], failure === "reservation" ? 16386 : Infinity);
    const reason = new Error(failure);
    const source: ByteSource = { async *[Symbol.asyncIterator]() { yield Uint8Array.of(97); throw reason; } };
    const context = { ...run.context,
      ...(failure === "source" ? { stdin: source } : {}),
      ...(["sink", "abort"].includes(failure) ? { stdout: { async write() {
        if (failure === "abort") run.controller.abort(reason);
        throw reason;
      } } } : {}),
    };
    const result = echo(context, failure === "record" ? { maxRecordBytes: 1 }
      : failure === "input" ? { maxInputBytes: 1 } : failure === "output" ? { maxOutputBytes: 1 } : {});
    if (failure === "abort") await assert.rejects(result, error => error === reason);
    else assert.equal((await result).exitCode, 1);
    assert.equal(run.memoryBudget.live, 0);
  });
}

test("retained row subarrays keep a shared chunk admitted until its last owner releases", async () => {
  const run = fixture([Uint8Array.of(97, 10, 98, 10), Uint8Array.of(99, 10)], 16384 + 6);
  const result = await command("paste", settings({}), async (context, budget) => {
    const inputs = new Inputs(context, budget, 10);
    try {
      const reader = await inputs.open("-");
      const first = (await reader.next())!;
      const field = budget.retainBytes(first.subarray(0, 1));
      budget.releaseBytes(first);
      const second = (await reader.next())!;
      assert.equal(run.memoryBudget.live, 16388);
      budget.releaseBytes(second);
      const third = (await reader.next())!;
      assert.equal(run.memoryBudget.live, 16390);
      assert.deepEqual([...field], [97]);
      await reader.close();
      assert.equal(run.memoryBudget.live, 16390, "closing the reader preserves caller-owned rows");
      budget.releaseBytes(field);
      assert.equal(run.memoryBudget.live, 16386);
      budget.releaseBytes(third);
      assert.equal(run.memoryBudget.live, 16384);
      return { exitCode: 0 };
    } finally { await inputs.close(); }
  }).execute(run.context);
  assert.equal(result.exitCode, 0);
  assert.equal(run.memoryBudget.live, 0);
});

for (const terminated of [true, false]) {
  test(`fragment concatenation admits overlap and retires fragments (terminated=${terminated})`, async () => {
    const run = fixture([Uint8Array.of(97), terminated ? Uint8Array.of(98, 10) : Uint8Array.of(98)], 16389);
    const result = await command("paste", settings({}), async (context, budget) => {
      const inputs = new Inputs(context, budget, 10);
      try {
        const reader = await inputs.open("-");
        const row = (await reader.next())!;
        assert.deepEqual([...row], [97, 98]);
        assert.equal(run.memoryBudget.peak, 16384 + (terminated ? 3 : 2) + 2);
        assert.equal(run.memoryBudget.live, 16384 + (terminated ? 2 : 0) + 2);
        budget.releaseBytes(row);
        await reader.close();
        assert.equal(run.memoryBudget.live, 16384);
        return { exitCode: 0 };
      } finally { await inputs.close(); }
    }).execute(run.context);
    assert.equal(result.exitCode, 0);
    assert.equal(run.memoryBudget.live, 0);
  });
}

for (const fail of [false, true]) {
  test(`buffer flush copies are admitted through sink completion (failure=${fail})`, async () => {
    const run = fixture([], 16387);
    let writes = 0;
    const result = await command("paste", settings({}), async (_context, budget) => {
      await budget.output([Uint8Array.of(97)]);
      assert.equal(run.memoryBudget.live, 16384);
      await budget.output([Uint8Array.of(98, 99, 10)]);
      assert.equal(run.memoryBudget.live, 16384);
      await budget.flushOutput();
      return { exitCode: 0 };
    }).execute({ ...run.context, stdout: { async write(bytes) {
      writes++;
      assert.equal(run.memoryBudget.live, 16384 + bytes.length);
      if (fail && writes === 2) throw new Error("sink failed");
    } } });
    assert.equal(result.exitCode, fail ? 1 : 0);
    assert.equal(writes, 2);
    assert.equal(run.memoryBudget.live, 0);
  });
}

for (const first of [true, false]) {
  test(`oversized output reuses admitted parts without a copy (first=${first})`, async () => {
    const chunk = new Uint8Array(20001); chunk[20000] = 10;
    const run = fixture([chunk], 16384 + chunk.length);
    const result = await command("paste", settings({}), async (context, budget) => {
      if (!first) await budget.output([Uint8Array.of(120)]);
      const inputs = new Inputs(context, budget, 10);
      try {
        const row = (await (await inputs.open("-")).next())!;
        await budget.output([row, Uint8Array.of(10)]);
        budget.releaseBytes(row);
        return { exitCode: 0 };
      } finally { await inputs.close(); }
    }).execute({ ...run.context, stdout: { async write(bytes) {
      if (bytes.length >= 20000) assert.equal(run.memoryBudget.live, 36385);
    } } });
    assert.equal(result.exitCode, 0);
    assert.equal(run.memoryBudget.live, 0);
    assert.deepEqual(run.memoryBudget.requests, first ? [16384, 20001] : [16384, 1, 20001]);
  });
}

test("streaming releases rows without accumulating the full input", async () => {
  const run = fixture(Array.from({ length: 32 }, () => Uint8Array.of(97, 10)), 16388);
  const result = await command("paste", settings({}), async (context, budget) => {
    const inputs = new Inputs(context, budget, 10);
    try {
      const reader = await inputs.open("-");
      while (true) {
        const row = await reader.next();
        if (row === undefined) break;
        await budget.output([row, Uint8Array.of(10)]);
        budget.releaseBytes(row);
      }
      return { exitCode: 0 };
    } finally { await inputs.close(); }
  }).execute(run.context);
  assert.equal(result.exitCode, 0);
  assert.equal(run.reads, 32);
  assert.equal(run.memoryBudget.live, 0);
  assert.equal(run.memoryBudget.peak, 16388);
});

for (const separator of [10, 0]) {
  test(`a separate terminator preserves owned payload without a second allocation (${separator})`, async () => {
    const payload = new Uint8Array(20000).fill(97);
    const run = fixture([], 16384 + payload.length + 1);
    const result = await command("paste", settings({}), async (context, budget) => {
      const inputs = new Inputs(context, budget, separator);
      try {
        const row = (await (await inputs.open("-")).next())!;
        await budget.output([row, Uint8Array.of(separator)]);
        budget.releaseBytes(row);
        return { exitCode: 0 };
      } finally { await inputs.close(); }
    }).execute({ ...run.context, stdin: { async *[Symbol.asyncIterator]() {
      yield payload;
      payload.fill(98);
      yield Uint8Array.of(separator);
    } } });
    assert.equal(result.exitCode, 0);
    assert.equal(run.output.length, payload.length + 1);
    assert.ok(run.output.slice(0, -1).every(byte => byte === 97));
    assert.equal(run.output.at(-1), separator);
    assert.deepEqual(run.memoryBudget.requests, [16384, 20000, 1]);
    assert.equal(run.memoryBudget.live, 0);
  });
}

test("a partial backing fragment still receives its own record allocation", async () => {
  const run = fixture([Uint8Array.of(120, 10, 97, 98), Uint8Array.of(10)]);
  const result = await command("paste", settings({}), async (context, budget) => {
    const inputs = new Inputs(context, budget, 10);
    try {
      const reader = await inputs.open("-");
      const first = (await reader.next())!;
      budget.releaseBytes(first);
      const second = (await reader.next())!;
      assert.deepEqual([...second], [97, 98]);
      assert.equal(second.buffer.byteLength, 2);
      budget.releaseBytes(second);
      return { exitCode: 0 };
    } finally { await inputs.close(); }
  }).execute(run.context);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(run.memoryBudget.requests, [16384, 4, 1, 2]);
  assert.equal(run.memoryBudget.live, 0);
});
