import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, command, settings } from "./table-text/internal.js";

function fixture() {
  const controller = new AbortController();
  const writes: Uint8Array[] = [];
  const errors: Uint8Array[] = [];
  const context: CommandContext = {
    command: "comm", args: [], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write(bytes) { writes.push(bytes); } },
    stderr: { async write(bytes) { errors.push(bytes); } },
    signal: controller.signal,
  };
  return { controller, writes, errors, context };
}

for (const wrapped of [false, true]) {
  test(`output rejection retires its yield before ${wrapped ? "command completion" : "direct cancellation"}`, async () => {
    const { controller, writes, errors, context } = fixture();
    const limits = settings({ limits: { maxOutputBytes: 1 } });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      const output = (budget: Budget) => {
        for (let index = 0; index < 1023; index++) assert.equal(budget.step(), undefined);
        try {
          return budget.output([Uint8Array.of(120, 120)]);
        } finally {
          assert.equal(budget.steps, 1024);
        }
      };
      if (wrapped) {
        const result = await command("comm", limits, (_context, budget) => {
          output(budget);
          assert.fail("over-limit output must throw synchronously");
        }).execute(context);
        assert.equal(result.exitCode, 1);
        assert.equal(new TextDecoder().decode(errors[0]), "comm: EFBIG: table-text output limit exceeded\n");
      } else {
        assert.throws(() => output(new Budget(context, limits)), { code: "EFBIG" });
      }
      controller.abort(new Error("cancel after output rejection"));
      await setImmediate();
      await setImmediate();
      assert.deepEqual(unhandled, []);
      assert.deepEqual(writes, []);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
}

test("admitted output yields at step 1024 and writes once", async () => {
  const { writes, context } = fixture();
  const budget = new Budget(context, settings({ limits: { maxOutputBytes: 2 } }));
  for (let index = 0; index < 1023; index++) assert.equal(budget.step(), undefined);
  const pending = budget.output([Uint8Array.of(120, 120)]);
  assert.ok(pending instanceof Promise);
  assert.deepEqual(writes, []);
  await pending;
  await budget.flushOutput();
  assert.equal(budget.steps, 1024);
  assert.deepEqual(writes, [Uint8Array.of(120, 120)]);
});

test("nonboundary output rejects its local limit without writing", () => {
  const { writes, context } = fixture();
  const budget = new Budget(context, settings({ limits: { maxOutputBytes: 1 } }));
  assert.throws(() => budget.output([Uint8Array.of(120, 120)]), { code: "EFBIG" });
  assert.equal(budget.steps, 1);
  assert.deepEqual(writes, []);
});

test("cancellation of an admitted output yield preserves the exact reason", async () => {
  const { controller, writes, context } = fixture();
  const budget = new Budget(context, settings({ limits: { maxOutputBytes: 2 } }));
  for (let index = 0; index < 1023; index++) assert.equal(budget.step(), undefined);
  const pending = budget.output([Uint8Array.of(120, 120)]);
  assert.ok(pending instanceof Promise);
  const reason = new Error("cancel admitted output");
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  await setImmediate();
  await setImmediate();
  assert.deepEqual(writes, []);
});
