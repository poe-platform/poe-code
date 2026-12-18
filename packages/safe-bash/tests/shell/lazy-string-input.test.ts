import assert from "node:assert/strict";
import { test } from "node:test";
import { inputBufferUsage, prepareBytesInput, ShellInput } from "../../src/shell/input.js";
import { Budget, resolveLimits } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

test("unread here strings are expanded without encoding their contents", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const value = "x".repeat(1_000_000);
  const encode = context.mock.method(TextEncoder.prototype, "encode");
  const result = await shell.exec('f() { return; }; for i in {1..3}; do : <<< "$v"; f <<< "$v"; done; : <<< "${effect:=expanded}"; say "$effect"', {
    state: { cwd: "/", variables: { v: value } },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "expanded\n");
  assert.equal(result.stderr, "");
  assert.equal(encode.mock.calls.filter(call => call.arguments[0] === `${value}\n`).length, 0);
});

test("string readiness does not encode; the first read preserves UTF-8 and encodes once", async context => {
  const value = "é😀\ud800\n";
  const expected = new TextEncoder().encode(value);
  const budget = new Budget(resolveLimits({ maxInputBytes: expected.length }));
  context.after(() => budget.close());
  const encode = context.mock.method(TextEncoder.prototype, "encode");
  const prepared = prepareBytesInput(value, budget);
  const input = new ShellInput(prepared.source, budget, budget.signal, prepared.options);
  context.after(async () => { await input.close(); await prepared.close(); });
  assert.equal(input.readiness(), "ready");
  assert.equal(input.readiness(), "ready");
  assert.equal(encode.mock.callCount(), 0);
  assert.deepEqual(inputBufferUsage(budget), { bytes: 0, buffers: 0 });
  const first = await input.read(2, budget.signal);
  assert.deepEqual(first.value, expected.subarray(0, 2));
  const rest = await input.read(expected.length, budget.signal);
  assert.deepEqual(rest.value, expected.subarray(2));
  assert.equal((await input.read(1, budget.signal)).done, true);
  assert.equal(input.readiness(), "eof");
  assert.equal(encode.mock.callCount(), 1);
  await prepared.close();
  assert.deepEqual(inputBufferUsage(budget), { bytes: 0, buffers: 0 });
});

for (const cancel of [false, true]) test(`unread string cleanup does not encode: cancellation=${cancel}`, async context => {
  const controller = new AbortController();
  const budget = new Budget(resolveLimits({}), controller.signal);
  context.after(() => budget.close());
  const encode = context.mock.method(TextEncoder.prototype, "encode");
  const prepared = prepareBytesInput("unused", budget);
  if (cancel) controller.abort(0);
  assert.equal(prepared.close(), prepared.close());
  if (cancel) await assert.rejects(prepared.source[Symbol.asyncIterator]().next(), error => Object.is(error, 0));
  else assert.equal((await prepared.source[Symbol.asyncIterator]().next()).done, true);
  assert.equal(encode.mock.callCount(), 0);
  assert.deepEqual(inputBufferUsage(budget), { bytes: 0, buffers: 0 });
});

for (const cancel of [false, true]) test(`deferred encoding failure releases input ownership: cancellation=${cancel}`, async context => {
  const controller = new AbortController();
  const budget = new Budget(resolveLimits({}), controller.signal);
  context.after(() => budget.close());
  const failure = new Error("encoding failed");
  const prepared = prepareBytesInput("text", budget);
  const encode = context.mock.method(TextEncoder.prototype, "encode", () => {
    assert.deepEqual(inputBufferUsage(budget), { bytes: 4, buffers: 1 });
    if (cancel) controller.abort(0);
    throw failure;
  });
  await assert.rejects(prepared.source[Symbol.asyncIterator]().next(), error => Object.is(error, cancel ? 0 : failure));
  assert.equal(encode.mock.callCount(), 1);
  assert.deepEqual(inputBufferUsage(budget), { bytes: 0, buffers: 0 });
  if (!cancel) assert.equal((await prepared.source[Symbol.asyncIterator]().next()).done, true);
  await prepared.close();
});

test("here strings validate unread UTF-8 bytes and preserve the newline when read", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const rejected = await shell.exec(': <<< "é😀"', { limits: { maxInputBytes: 6 } });
  assert.notEqual(rejected.exitCode, 0);
  const result = await shell.exec('pass <<< "é😀"', { limits: { maxInputBytes: 7 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "é😀\n");
  assert.equal(result.stderr, "");
});
