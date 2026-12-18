import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { emit, settings } from "./time-env/shared.js";

const limits = settings({}).limits;

function recordingBudget(denyAt = Infinity) {
  let live = 0;
  const reservations: number[] = [];
  const reason = { denied: true };
  return {
    reason, reservations,
    get live() { return live; },
    reserve(bytes: number) {
      reservations.push(bytes);
      if (reservations.length === denyAt) throw reason;
      live += bytes;
      let released = false;
      return () => {
        assert.equal(released, false, "release each reservation exactly once");
        released = true;
        live -= bytes;
      };
    },
  };
}

function context(memoryBudget = recordingBudget()): CommandContext {
  const argumentValues = createCommandArguments([]);
  return {
    command: "test", args: argumentValues.args, argumentValues, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} }, memoryBudget,
  };
}

for (const denied of [1, 2]) {
  test(`output admission ${denied} denies before its allocation`, async t => {
    const budget = recordingBudget(denied);
    const ctx = context(budget);
    const encode = t.mock.method(TextEncoder.prototype, "encode");
    const slice = t.mock.method(Uint8Array.prototype, "slice");
    const write = t.mock.method(ctx.stdout, "write");
    await assert.rejects(emit(ctx, "é\n", limits, 2), error => error === budget.reason);
    assert.equal(encode.mock.callCount(), denied - 1);
    assert.equal(slice.mock.callCount(), 0);
    assert.equal(write.mock.callCount(), 0);
    assert.equal(budget.live, 0);
  });
}

for (const failure of ["abort", "limit"] as const) {
  test(`${failure} prevents output allocation and admission`, async t => {
    const budget = recordingBudget();
    const controller = new AbortController();
    const reason = { cancelled: true };
    if (failure === "abort") controller.abort(reason);
    const ctx = { ...context(budget), signal: controller.signal };
    const encode = t.mock.method(TextEncoder.prototype, "encode");
    const slice = t.mock.method(Uint8Array.prototype, "slice");
    const write = t.mock.method(ctx.stdout, "write");
    await assert.rejects(emit(ctx, "é\n", { ...limits, maxOutputBytes: 2 }),
      error => failure === "abort" ? error === reason : (error as { code: string }).code === "EFBIG");
    assert.equal(encode.mock.callCount(), 0);
    assert.equal(slice.mock.callCount(), 0);
    assert.equal(write.mock.callCount(), 0);
    assert.deepEqual(budget.reservations, []);
  });
}

for (const value of ["é🙂\n", Uint8Array.of(0xff, 10)]) {
  test(`output owns encoded bytes and the pending copy for ${typeof value}`, async t => {
    const budget = recordingBudget();
    const expected = typeof value === "string" ? new TextEncoder().encode(value) : value;
    const ctx = context(budget);
    const encode = TextEncoder.prototype.encode;
    t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, input: string) {
      assert.equal(budget.live, expected.length, "admit encoded storage before allocation");
      return encode.call(this, input);
    });
    const slice = Uint8Array.prototype.slice;
    t.mock.method(Uint8Array.prototype, "slice", function (this: Uint8Array, start: number, end: number) {
      assert.equal(budget.live, expected.length * (typeof value === "string" ? 2 : 1), "admit copy before allocation");
      return slice.call(this, start, end);
    });
    ctx.stdout.write = async chunk => {
      assert.deepEqual(chunk, expected);
      assert.notEqual(chunk, value);
      assert.equal(budget.live, expected.length * (typeof value === "string" ? 2 : 1));
    };
    await emit(ctx, value, { ...limits, maxOutputBytes: expected.length });
    assert.equal(budget.live, 0);
    assert.deepEqual(budget.reservations, typeof value === "string" ? [7, 7] : [2]);
  });
}

for (const failAt of [1, 2]) {
  for (const synchronous of [false, true]) {
    test(`output releases storage after ${synchronous ? "sync" : "async"} write ${failAt} failure`, async () => {
      const budget = recordingBudget();
      const ctx = context(budget);
      const reason = { sinkFailure: true };
      let writes = 0;
      ctx.stdout.write = chunk => {
        writes++;
        assert.equal(chunk.length, writes === 1 ? 16384 : 1);
        assert.equal(budget.live, 16385 + chunk.length);
        if (writes !== failAt) return Promise.resolve();
        if (synchronous) throw reason;
        return Promise.reject(reason);
      };
      await assert.rejects(emit(ctx, "a".repeat(16385), limits), error => error === reason);
      assert.equal(writes, failAt);
      assert.equal(budget.live, 0);
    });
  }
}

for (const outcome of ["success", "abort-resolve", "abort-reject"] as const) {
  test(`held write preserves backpressure and memory: ${outcome}`, async () => {
    const budget = recordingBudget();
    const controller = new AbortController();
    const ctx = { ...context(budget), signal: controller.signal };
    let resolveWrite!: () => void;
    let rejectWrite!: (reason: unknown) => void;
    const held = new Promise<void>((resolve, reject) => { resolveWrite = resolve; rejectWrite = reject; });
    let enterWrite!: () => void;
    const entered = new Promise<void>(resolve => { enterWrite = resolve; });
    const reason = { cancelled: true };
    let writes = 0;
    ctx.stdout.write = chunk => {
      writes++;
      assert.equal(chunk.length, writes === 1 ? 16384 : 1);
      assert.equal(budget.live, 16385 + chunk.length);
      enterWrite();
      return writes === 1 ? held : Promise.resolve();
    };
    const output = emit(ctx, "a".repeat(16385), limits);
    await entered;
    assert.equal(writes, 1);
    if (outcome !== "success") {
      controller.abort(reason);
      await assert.rejects(output, error => error === reason);
      assert.equal(writes, 1);
      assert.equal(budget.live, 16384, "sink retains its copy after emitter aborts");
    }
    if (outcome === "abort-reject") rejectWrite(new Error("late sink rejection"));
    else resolveWrite();
    if (outcome === "success") await output;
    // Run the pending sink's settlement handlers, without timers.
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(budget.live, 0);
    assert.equal(writes, outcome === "success" ? 2 : 1);
  });
}

test("encoding failure releases admitted storage", async t => {
  const budget = recordingBudget();
  const ctx = context(budget);
  const reason = { encodeFailure: true };
  t.mock.method(TextEncoder.prototype, "encode", () => { throw reason; });
  await assert.rejects(emit(ctx, "é\n", limits), error => error === reason);
  assert.deepEqual(budget.reservations, [3]);
  assert.equal(budget.live, 0);
});
