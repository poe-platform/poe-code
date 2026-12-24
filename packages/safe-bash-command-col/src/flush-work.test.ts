import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { ByteSource } from "safe-bash-contracts";
import { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";
import { createColCommand, type ColCommandsOptions } from "./index.js";

const quantum = 4096; // Session's cooperative-work quantum.

async function run(input: ByteSource, options: ColCommandsOptions = {}, args: string[] = [],
  signal = new AbortController().signal, write?: (bytes: Uint8Array) => Promise<void>) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createColCommand(options).execute({
    command: "col", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: input,
    stdout: { write: write ?? (async bytes => { stdout.push(bytes.slice()); }) },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal,
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

function observeFlush(t: TestContext, text: string, onYield?: () => void) {
  let flushing = false, closed = false, work = 0, interval = 0, longest = 0, steps = 0;
  const operation = () => {
    if (flushing) { work++; interval++; longest = Math.max(longest, interval); }
  };
  const encode = TextEncoder.prototype.encode;
  TextEncoder.prototype.encode = function(text) {
    operation();
    return encode.call(this, text);
  };
  const entries = Map.prototype[Symbol.iterator];
  Map.prototype[Symbol.iterator] = function* () {
    for (const entry of entries.call(this)) { operation(); yield entry; }
    return undefined;
  };
  const sort = Array.prototype.sort;
  Array.prototype.sort = function(compare) {
    return sort.call(this, compare && ((a, b) => { operation(); return compare(a, b); }));
  };
  const step = Session.prototype.step;
  Session.prototype.step = function(count = 1) {
    if (flushing) { interval = 0; steps += count; }
    const result = step.call(this, count);
    if (flushing && result) onYield?.();
    return result;
  };
  t.after(() => {
    TextEncoder.prototype.encode = encode;
    Map.prototype[Symbol.iterator] = entries;
    Array.prototype.sort = sort;
    Session.prototype.step = step;
  });
  const input: ByteSource = { [Symbol.asyncIterator]() {
    let sent = false;
    return {
      async next() {
        if (sent) { flushing = true; return { done: true, value: undefined }; }
        sent = true;
        return { done: false, value: Buffer.from(text) };
      },
      async return() { closed = true; return { done: true, value: undefined }; },
    };
  } };
  return { input, state: () => ({ flushing, closed, work, longest, steps }) };
}

for (const [name, input] of [
  ["long row", "a".repeat(quantum) + "\n"],
  ["overstrike stack", "a\b".repeat(quantum - 1) + "a\n"],
  ["permuted columns", "a ".repeat(quantum / 2) + "\r" + " b".repeat(quantum / 2) + "\n"],
  ["reverse rows", "a\r\v".repeat(quantum) + "z"],
] as const) for (const allowance of [1, 32]) for (const args of name === "overstrike stack" ? [[]] : [[], ["-b"]]) {
  test(`col ${args} bounds ${name} flush work with ${allowance} admitted steps`, async t => {
    const probe = observeFlush(t, input);
    const result = await run(probe.input, { limits: { maxSteps: input.length + 2 + allowance } }, args);
    assert.ok(probe.state().flushing);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /step limit exceeded/u);
    assert.ok(result.stdout.length <= allowance);
    assert.ok(probe.state().closed, "stdin iterator must be closed on failure");
    assert.ok(probe.state().work < quantum, JSON.stringify(probe.state()));
    assert.ok(probe.state().longest < quantum, JSON.stringify(probe.state()));
  });
}

for (const args of [[], ["-b"]]) test(`col ${args} cancels during flush within the shared work quantum`, async t => {
  const controller = new AbortController(), reason = new Error("cancel flush");
  let cancelled = false;
  const probe = observeFlush(t, "a".repeat(quantum * 2) + "\n", () => {
    cancelled = true;
    controller.abort(reason);
  });
  await assert.rejects(run(probe.input, {}, args, controller.signal), error => error === reason);
  assert.ok(cancelled);
  assert.ok(probe.state().closed);
  assert.ok(probe.state().steps <= quantum, JSON.stringify(probe.state()));
  assert.ok(probe.state().work <= quantum, JSON.stringify(probe.state()));
});

test("col preserves column and overstrike order with ample work admission", async () => {
  const text = "a ".repeat(64) + "\r" + " b".repeat(64) + "\rc\bd\n";
  const input: ByteSource = { async *[Symbol.asyncIterator]() { yield Buffer.from(text); } };
  assert.deepEqual(await run(input, { limits: { maxSteps: 10000 } }), {
    exitCode: 0, stdout: "a\bc\bdb" + "ab".repeat(63) + "\n", stderr: "",
  });
});

for (const args of [["-l1"], ["-bl1"]]) test(`col ${args} waits for output backpressure before pulling more input`, async () => {
  let pulls = 0, writes = 0;
  let release!: () => void, blocked!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const writing = new Promise<void>(resolve => { blocked = resolve; });
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    pulls++; yield Buffer.from("a\n".repeat(40));
    pulls++; yield Buffer.from("b\n");
  } };
  const pending = run(input, { limits: { maxChunkBytes: 80 } }, args, undefined, async () => {
    writes++; blocked(); await gate;
  });
  try {
    await writing;
    assert.equal(pulls, 1);
    assert.equal(writes, 1);
  } finally { release(); }
  assert.equal((await pending).exitCode, 0);
});


test("col charges ordering comparisons as well as retained-cell visits", async () => {
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    yield Buffer.from("a ".repeat(64) + "\r" + " b".repeat(64) + "\n");
  } };
  // Enough for input, linear map copies, cell visits and output, but not sorting.
  const result = await run(input, { limits: { maxSteps: 1024 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /step limit exceeded/u);
});

test("col closes live input when an intermediate flush exhausts admission", async () => {
  const text = "a".repeat(quantum) + "\n".repeat(100) + "z";
  let closed = false, pulls = 0;
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    try {
      pulls++; yield Buffer.from(text);
      pulls++; assert.fail("must reject during the intermediate flush");
    } finally { closed = true; }
  } };
  const result = await run(input, { limits: { maxSteps: text.length + 2 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /step limit exceeded/u);
  assert.equal(pulls, 1);
  assert.ok(closed);
});

test("col releases retained multibyte overstrikes after flushing", async () => {
  const text = "é\bZ\n".repeat(100);
  const input: ByteSource = { async *[Symbol.asyncIterator]() { yield Buffer.from(text); } };
  for (const args of [["-l1"], ["-bl1"]]) {
    assert.deepEqual(await run(input, { limits: { maxRecordBytes: 60 } }, args), {
      exitCode: 0, stdout: (args[0] === "-l1" ? "é\bZ\n" : "Z\n").repeat(100), stderr: "",
    });
  }
});

test("col flushes ordered columns within a linear work budget", async () => {
  const text = "a".repeat(256) + "\n";
  const input: ByteSource = { async *[Symbol.asyncIterator]() { yield Buffer.from(text); } };
  assert.deepEqual(await run(input, { limits: { maxSteps: 1400 } }), {
    exitCode: 0, stdout: text, stderr: "",
  });
});

test("col -b processes plain rows within two character visits and bounded output work", async () => {
  const text = "a".repeat(256) + "\n";
  const input: ByteSource = { async *[Symbol.asyncIterator]() { yield Buffer.from(text); } };
  assert.deepEqual(await run(input, { limits: { maxSteps: 600 } }, ["-b"]), {
    exitCode: 0, stdout: text, stderr: "",
  });
});

test("col -b bounds conversion of a plain row when a wide character arrives", async () => {
  let closed = false;
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    try {
      yield Buffer.from("a".repeat(quantum));
      yield Buffer.from("界");
      assert.fail("conversion must exhaust the work budget before reading more input");
    } finally { closed = true; }
  } };
  const result = await run(input, { limits: { maxSteps: quantum + 32 } }, ["-b"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /step limit exceeded/u);
  assert.ok(closed);
});
