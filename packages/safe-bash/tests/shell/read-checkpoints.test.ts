import assert from "node:assert/strict";
import { test } from "node:test";
import { toByteSource } from "../../src/contracts/index.js";
import { ShellInput } from "../../src/shell/input.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const { name, text, value, count, raw } of [
  ...[1023, 1024, 1025, 65536, 262144].map(count => ({ name: `${count} ASCII bytes`, text: "x".repeat(count), value: "x".repeat(count), count, raw: true })),
  { name: "escaped continuations", text: `${"x\\\n".repeat(2048)}z`, value: `${"x".repeat(2048)}z`, count: 2049, raw: false },
  { name: "ignored NULs", text: `${"x\0".repeat(2048)}z`, value: `${"x".repeat(2048)}z`, count: 2049, raw: true },
  { name: "multibyte characters", text: "€".repeat(2048), value: "€".repeat(2048), count: 2048, raw: true },
]) {
  test(`fixed-length read coalesces checkpoints for ${name}`, async context => {
    const budget = new Budget(defaultLimits);
    const bytes = new TextEncoder().encode(`${text}\n`);
    const input = new ShellInput(toByteSource(bytes), budget);
    const positions: number[] = [];
    const immediate = globalThis.setImmediate;
    context.mock.method(globalThis, "setImmediate", (callback: () => void) => {
      positions.push(input.position);
      return immediate(callback);
    });
    try {
      const record = await input.line(raw, { count, exact: true });
      try {
        assert.equal(record.reason, "count");
        assert.equal(record.value, value);
      } finally { await record.release(); }
      assert.equal(input.position, bytes.length - 1);
      context.diagnostic(`${bytes.length - 1} consumed bytes: ${positions.length} scheduled turns`);
      assert.ok(positions.length <= Math.floor((bytes.length - 1) / 1024));
      let previous = 0;
      for (const position of positions) {
        assert.ok(position - previous >= 1024, `redundant turn between bytes ${previous} and ${position}`);
        assert.ok(position - previous <= 1027, `missed checkpoint between bytes ${previous} and ${position}`);
        previous = position;
      }
      assert.ok(input.position - previous < 1024);
      const trailing = await input.read(1, budget.signal);
      assert.equal(trailing.done, false);
      assert.deepEqual(trailing.value, Uint8Array.of(10));
    } finally { await input.close(); budget.close(); budget.values.close(); }
  });
}

for (const { name, text, count, raw } of [
  { name: "escaped continuations", text: `${"\\\n".repeat(2048)}z`, count: 1, raw: false },
  { name: "ignored NULs", text: `${"\0".repeat(4096)}z`, count: 1, raw: true },
  { name: "multibyte characters", text: "€".repeat(2048), count: 2048, raw: true },
]) {
  test(`fixed-length read remains cancellable through ${name}`, async () => {
    const controller = new AbortController();
    const reason = new Error("cancel fixed-length read");
    const budget = new Budget(defaultLimits, controller.signal);
    const input = new ShellInput(toByteSource(text), budget);
    const abort = setImmediate(() => controller.abort(reason));
    try {
      await assert.rejects(input.line(raw, { count, exact: true }), error => error === reason);
      assert.ok(input.position >= 1024 && input.position <= 1027);
    } finally {
      clearImmediate(abort);
      try { await assert.rejects(input.close(), error => error === reason); }
      finally { budget.close(); budget.values.close(); }
    }
  });
}

test("read -r -N preserves REPLY and leaves the trailing newline unread", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const text = "x".repeat(65536);
  const result = await shell.exec('read -r -N 65536; args "$?" "$REPLY"; read -r; args "$?" "$REPLY"', { stdin: `${text}\n` });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, JSON.stringify(["0", text]) + JSON.stringify(["0", ""]));
});
