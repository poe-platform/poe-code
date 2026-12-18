import assert from "node:assert/strict";
import test from "node:test";

import { shellValueFromBytes } from "../../src/contracts/value.js";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { ArrayLedger, ArrayOwner } from "../../src/shell/arrays/ledger.js";
import { setup } from "./helpers.js";

for (const length of [4096, 4097, 8193]) {
  test(`associative keys of ${length} bytes use bounded encoding blocks`, async t => {
    const ledger = new ArrayLedger(1048576, 16384);
    const owner = ArrayOwner.create(ledger);
    t.after(() => owner.close());
    const binding = IndexedBinding.create(owner, true);
    const signal = new AbortController().signal;
    const bytes = Uint8Array.from({ length }, (_, index) => index % 256);
    const key = shellValueFromBytes(bytes);
    const before = ledger.snapshot().used;
    const checkpoint = t.mock.method(ledger, "checkpoint");
    for (let i = 0; i < 3; i++) {
      assert.equal(await binding.keyIdentity(key, owner, signal), Buffer.from(bytes).toString("hex"));
    }
    const calls = checkpoint.mock.calls;
    assert.ok(calls.length <= 3 * Math.ceil(length / 4096), "checkpoint count must scale with blocks, not bytes");
    assert.equal(calls.reduce((sum, call) => sum + (call.arguments[1] ?? 1), 0), length * 3);
    assert.ok(calls.every(call => (call.arguments[1] ?? 1) <= 4096));
    const after = ledger.snapshot().used;
    assert.deepEqual(after.slice(0, 4), before.slice(0, 4), "scratch storage must be released");
    const work = after[6]! - before[6]!;
    assert.ok(work >= 3 * length && work <= 3 * (length + 32), "work must remain proportional to bytes");
  });
}

test("long associative keys preserve raw and multibyte identity through shell lookups", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const prefix = "x".repeat(4095);
  const result = await shell.exec(`
    k='${prefix}😀é'; x='${prefix}x'$'\\377'; y='${prefix}x'$'\\376'
    declare -A a
    a[$k]=unicode; a[$x]=first; a[$y]=second
    for i in {1..10}; do v=\${a[$k]}; done
    say "$v" "\${a[$x]}" "\${a[$y]}" "\${#a[@]}"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "unicode first second 3\n");
});

test("long associative key encoding preserves cancellation and releases scratch storage", async t => {
  const ledger = new ArrayLedger(1048576, 16384);
  const owner = ArrayOwner.create(ledger);
  t.after(() => owner.close());
  const binding = IndexedBinding.create(owner, true);
  const before = ledger.snapshot().used.slice(0, 4);
  const controller = new AbortController();
  const reason = new Error("stop encoding");
  const original = ledger.checkpoint.bind(ledger);
  let checks = 0;
  t.mock.method(ledger, "checkpoint", (signal?: AbortSignal, units = 1) => {
    if (++checks === 2) queueMicrotask(() => controller.abort(reason));
    return original(signal, units);
  });
  await assert.rejects(binding.keyIdentity("x".repeat(16384), owner, controller.signal), error => error === reason);
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), before);
  await assert.rejects(binding.keyIdentity("x".repeat(4097), owner, controller.signal), error => error === reason);
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), before);
});

test("long associative key encoding cannot bypass the work limit", async t => {
  const ledger = new ArrayLedger(1048576, 16384);
  const owner = ArrayOwner.create(ledger);
  t.after(() => owner.close());
  const binding = IndexedBinding.create(owner, true);
  const snapshot = ledger.snapshot();
  owner.chargeWork(snapshot.caps![6]! - snapshot.used[6]! - 2048);
  const before = ledger.snapshot().used.slice(0, 4);
  await assert.rejects(binding.keyIdentity("x".repeat(4097), owner, new AbortController().signal), /work/);
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), before);
});
