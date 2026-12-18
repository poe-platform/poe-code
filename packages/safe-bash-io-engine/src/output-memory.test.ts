import assert from "node:assert/strict";
import test from "node:test";
import { createBytePipe, readBytes, type ByteSink, type CommandContext } from "safe-bash-contracts";
import { encoder, output } from "./internal.js";

function ledger(limit = Infinity) {
  let live = 0;
  const requests: number[] = [];
  const denied = new Error("memory denied");
  return {
    requests, denied,
    get live() { return live; },
    reserve(bytes: number) {
      requests.push(bytes);
      if (live + bytes > limit) throw denied;
      live += bytes;
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; };
    },
  };
}

function context(stdout: ByteSink, memoryBudget = ledger(), signal = new AbortController().signal): CommandContext {
  return { stdout, memoryBudget, signal } as unknown as CommandContext;
}

for (const path of ["range", "sync", "async", "pipe"] as const) {
  test(`output denies encoding before allocation or ${path} sink entry`, async t => {
    const memory = ledger(31);
    const write = t.mock.fn(async () => {});
    const sync = t.mock.fn(() => true);
    const sink = { write, ...(path === "range" ? { writeRangeSync: sync } : {}),
      ...(path === "sync" ? { writeSync: sync } : {}), isPipeStage: path === "pipe" };
    const encode = t.mock.method(encoder, "encode");
    await assert.rejects(async () => output(context(sink, memory), "é".repeat(16)), error => error === memory.denied);
    assert.deepEqual(memory.requests, [32]);
    assert.equal(encode.mock.callCount(), 0);
    assert.equal(write.mock.callCount(), 0);
    assert.equal(sync.mock.callCount(), 0);
    assert.equal(memory.live, 0);
  });

  test(`output preserves exact bytes and retires memory on ${path} writes`, async () => {
    for (const text of ["", "ASCII\0\n", "é中😀", "\ud800x\udc00"]) {
      const expected = encoder.encode(text);
      const memory = ledger(expected.length);
      const accept = (bytes: Uint8Array) => {
        assert.equal(memory.live, expected.length);
        assert.deepEqual(bytes, expected);
        return true;
      };
      const sink = { async write(bytes: Uint8Array) { accept(bytes); },
        ...(path === "range" ? { writeRangeSync: accept } : {}),
        ...(path === "sync" ? { writeSync: accept } : {}),
        ...(path === "pipe" ? { isPipeStage: true, writeSync() { assert.fail("pipe sync write"); } } : {}),
      };
      const pending = output(context(sink, memory), text);
      if (path === "range" || path === "sync") {
        assert.equal(memory.live, 0);
        assert.equal(Reflect.get(pending, Symbol.for("safe-bash.syncResolved")), true);
      }
      await pending;
      assert.deepEqual(memory.requests, [expected.length]);
      assert.equal(memory.live, 0);
    }
  });
}

for (const outcome of ["success", "reject", "abort"] as const) test(`pending output holds memory until ${outcome}`, async () => {
  const memory = ledger(4);
  const controller = new AbortController();
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const sinkWrite = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  const reason = new Error(outcome);
  const pending = output(context({ write() { return sinkWrite; } }, memory, controller.signal), "éé");
  await Promise.resolve();
  assert.equal(memory.live, 4);
  if (outcome === "success") { resolve(); await pending; }
  else {
    const rejected = assert.rejects(pending, error => error === reason);
    if (outcome === "reject") reject(reason);
    else controller.abort(reason);
    await rejected;
  }
  assert.equal(memory.live, 0);
  resolve();
});

for (const stage of ["encode", "range", "sync", "async"] as const) test(`output retires memory when ${stage} throws`, async t => {
  const memory = ledger(4);
  const reason = new Error(stage);
  const fail = () => { assert.equal(memory.live, 4); throw reason; };
  const sink = { write: stage === "async" ? fail : async () => {},
    ...(stage === "range" ? { writeRangeSync: fail } : {}),
    ...(stage === "sync" ? { writeSync: fail } : {}),
  };
  if (stage === "encode") t.mock.method(encoder, "encode", fail);
  await assert.rejects(async () => output(context(sink, memory), "éé"), error => error === reason);
  assert.equal(memory.live, 0);
});

test("declined fast paths reuse one admitted encoding until the asynchronous write settles", async () => {
  const memory = ledger(4);
  const chunks: Uint8Array[] = [];
  let resolve!: () => void;
  const sinkWrite = new Promise<void>(yes => { resolve = yes; });
  const decline = (bytes: Uint8Array) => { chunks.push(bytes); return false; };
  const pending = output(context({ writeRangeSync: decline, writeSync: decline,
    write(bytes: Uint8Array) { chunks.push(bytes); return sinkWrite; },
  } as ByteSink, memory), "éé");
  assert.equal(memory.live, 4);
  assert.equal(chunks.length, 3);
  assert.ok(chunks.every(chunk => chunk === chunks[0]));
  resolve();
  await pending;
  assert.deepEqual(memory.requests, [4]);
  assert.equal(memory.live, 0);
});

test("caller-owned bytes are passed through without a new encoding reservation", async () => {
  const bytes = encoder.encode("éé");
  const memory = ledger(0);
  await output(context({ async write(chunk) { assert.equal(chunk, bytes); } }, memory), bytes);
  assert.deepEqual(memory.requests, []);
});

test("already aborted output does not reserve or enter the sink", async () => {
  const memory = ledger();
  const reason = new Error("cancelled");
  await assert.rejects(async () => output(context({ async write() { assert.fail("sink entry"); } }, memory, AbortSignal.abort(reason)), "text"), error => error === reason);
  assert.deepEqual(memory.requests, []);
});

test("retaining sink storage remains charged after encoding storage retires", async () => {
  const memory = ledger(8);
  let retained: Uint8Array | undefined;
  let releaseSink: (() => void) | undefined;
  await output(context({ async write(bytes) {
    releaseSink = memory.reserve(bytes.length);
    retained = bytes.slice();
    assert.equal(memory.live, 8);
  } }, memory), "éé");
  assert.equal(memory.live, 4);
  assert.deepEqual(retained, encoder.encode("éé"));
  releaseSink!();
  assert.equal(memory.live, 0);
});

test("pipe backpressure keeps encoding admitted until the reader consumes the bytes", async () => {
  const memory = ledger(4);
  const pipe = createBytePipe({ highWaterMark: 1 });
  await pipe.writable.write(new Uint8Array([0]));
  const pending = output(context(Object.assign(pipe.writable, { isPipeStage: true }), memory), "éé");
  await Promise.resolve();
  assert.equal(memory.live, 4);
  const reader = readBytes(pipe.readable)[Symbol.asyncIterator]();
  assert.deepEqual((await reader.next()).value, new Uint8Array([0]));
  assert.deepEqual((await reader.next()).value, encoder.encode("éé"));
  await pending;
  assert.equal(memory.live, 0);
  await pipe.close();
  assert.equal((await reader.next()).done, true);
});
