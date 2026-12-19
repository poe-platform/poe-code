import assert from "node:assert/strict";
import test from "node:test";
import { getCommandArguments } from "../../src/contracts/index.js";
import { shellValueBytes, shellValueFromBytes } from "../../src/contracts/value.js";
import { valueToken } from "../../src/shell/arrays/bindings.js";
import { ArrayLedger, ArrayOwner } from "../../src/shell/arrays/ledger.js";
import { setup } from "./helpers.js";

for (const text of ["", "x".repeat(32768), "x".repeat(131072), "\uFEFF" + "x".repeat(1020) + "😀é"]) {
  test(`decoded array admission reuses the byte count for ${text.length} UTF-16 units`, async t => {
    const ledger = new ArrayLedger(1048576, 16384);
    const owner = ArrayOwner.create(ledger);
    t.after(() => owner.close());
    const bytes = new TextEncoder().encode(text);
    const before = ledger.snapshot().used;
    const checkpoint = t.mock.method(ledger, "checkpoint");
    const token = await valueToken(owner, shellValueFromBytes(bytes), new AbortController().signal);
    assert.equal(token.shellValue, text);
    assert.equal(token.bytes, bytes.length);
    assert.deepEqual(shellValueBytes(token.shellValue), bytes);
    const after = ledger.snapshot().used;
    assert.equal(after[2]! - before[2]!, bytes.length);
    assert.equal(after[3]! - before[3]!, 96);
    const work = after[6]! - before[6]!;
    assert.ok(work >= bytes.length + text.length && work <= 3 * bytes.length + 64);
    token.release();
    assert.deepEqual(ledger.snapshot().used.slice(0, 4), before.slice(0, 4));
    const calls = checkpoint.mock.calls;
    assert.ok(calls.length <= Math.ceil(bytes.length / 1024) + 1, "decoding must not traverse the text a second time");
    assert.equal(calls.reduce((sum, call) => sum + (call.arguments[1] ?? 1), 0), bytes.length);
  });
}

test("invalid UTF-8 retains its exact raw bytes and releases temporary storage", async t => {
  const ledger = new ArrayLedger(1048576, 16384);
  const owner = ArrayOwner.create(ledger);
  t.after(() => owner.close());
  const bytes = new Uint8Array(2049).fill(120);
  bytes[1023] = 255;
  const before = ledger.snapshot().used;
  const token = await valueToken(owner, shellValueFromBytes(bytes), new AbortController().signal);
  assert.notEqual(typeof token.shellValue, "string");
  assert.equal(token.bytes, bytes.length);
  assert.deepEqual(shellValueBytes(token.shellValue), bytes);
  const after = ledger.snapshot().used;
  assert.equal(after[2]! - before[2]!, bytes.length * 4);
  assert.equal(after[3]! - before[3]!, 192);
  const work = after[6]! - before[6]!;
  assert.ok(work >= bytes.length && work <= 2 * bytes.length + 64);
  token.release();
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), before.slice(0, 4));
});

for (const stopAt of [0, 1, 2]) {
  test(`decoded admission preserves cancellation at checkpoint ${stopAt}`, async t => {
    const ledger = new ArrayLedger(1048576, 16384);
    const owner = ArrayOwner.create(ledger);
    t.after(() => owner.close());
    const before = ledger.snapshot().used.slice(0, 4);
    const controller = new AbortController();
    const reason = new Error("stop decoding");
    const checkpoint = ledger.checkpoint.bind(ledger);
    let calls = 0;
    t.mock.method(ledger, "checkpoint", (signal?: AbortSignal, units = 1) => {
      if (++calls === stopAt) queueMicrotask(() => controller.abort(reason));
      return checkpoint(signal, units);
    });
    if (stopAt === 0) controller.abort(reason);
    await assert.rejects(valueToken(owner, shellValueFromBytes(new Uint8Array(stopAt ? 2048 : 0)), controller.signal), error => error === reason);
    assert.deepEqual(ledger.snapshot().used.slice(0, 4), before);
  });
}

for (const limit of ["payload", "work"]) {
  test(`decoded admission still enforces the ${limit} limit`, async t => {
    const ledger = new ArrayLedger(limit === "work" ? 4096 : 1024, 16);
    const owner = ArrayOwner.create(ledger);
    t.after(() => owner.close());
    const bytes = new Uint8Array(300).fill(120);
    if (limit === "work") {
      const snapshot = ledger.snapshot();
      owner.chargeWork(snapshot.caps![6]! - snapshot.used[6]! - 500);
    }
    const before = ledger.snapshot().used.slice(0, 4);
    await assert.rejects(valueToken(owner, shellValueFromBytes(bytes), new AbortController().signal), error => error instanceof Error && error.message.includes(limit));
    assert.deepEqual(ledger.snapshot().used.slice(0, 4), before);
  });
}

test("mapfile stores exact BOM, split multibyte and invalid bytes", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  shell.register({ name: "raw", async execute(context) {
    const args = getCommandArguments(context);
    for (let index = 0; index < args.values.length; index++) await context.stdout.write(args.bytes(index)!);
    return { exitCode: 0 };
  } });
  const text = new TextEncoder().encode("\uFEFF" + "x".repeat(1020) + "😀é");
  const bytes = new Uint8Array(text.length + 3);
  bytes.set(text);
  bytes.set([10, 255, 10], text.length);
  const stdin = { async *[Symbol.asyncIterator]() {
    yield bytes.subarray(0, 1024);
    yield bytes.subarray(1024);
  } };
  const result = await shell.exec('mapfile rows; raw "${rows[@]}"', { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdoutBytes, bytes);
});
