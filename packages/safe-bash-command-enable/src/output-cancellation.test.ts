import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { CommandContext } from "safe-bash-contracts";
import { createEnableCommand } from "./index.js";

for (const stream of ["stdout", "stderr"] as const) {
  for (const subsequent of [false, true]) {
    for (const stalled of [false, true]) {
      test(`enable preserves cancellation on ${stream}, subsequent=${subsequent}, stalled=${stalled}`, async () => {
        const controller = new AbortController();
        const reason = { cancelled: true };
        const disabled = new Set<string>();
        const writes: string[] = [];
        const pending = Promise.withResolvers<void>();
        const observedWriter = pending.promise.catch(() => {});
        const started = Promise.withResolvers<void>();
        const sink = { write(bytes: Uint8Array) {
          writes.push(new TextDecoder().decode(bytes));
          started.resolve();
          if (stalled) return pending.promise;
          controller.abort(reason);
          return Promise.resolve();
        } };
        const context = {
          args: stream === "stdout" ? [] : ["-n", "missing", ...(subsequent ? [":", "other"] : [])],
          signal: controller.signal,
          stdout: { write() { assert.fail("unexpected stdout"); } },
          stderr: { write() { assert.fail("unexpected stderr"); } },
          [stream]: sink,
        } as unknown as CommandContext;
        const command = createEnableCommand({
          builtins: new Set(subsequent ? [":", "echo"] : [":"]), disabled,
        });
        let outcome: unknown = "pending";
        const execution = Promise.resolve(command.execute(context)).then(
          result => { outcome = result; },
          error => { outcome = error; },
        );
        try {
          await started.promise;
          if (stalled) controller.abort(reason);
          await setImmediate();
          assert.equal(outcome, reason, "cancellation must settle without releasing the writer");
          assert.deepEqual(writes, [stream === "stdout" ? "enable :\n" : "enable: missing: not a shell builtin\n"]);
          assert.deepEqual([...disabled], []);
          assert.equal(getEventListeners(controller.signal, "abort").length, 0);
        } finally {
          if (subsequent) pending.reject(new Error("late writer failure"));
          else pending.resolve();
          await observedWriter;
          await execution;
        }
      });
    }
  }

  for (const failure of [false, true]) {
    test(`enable respects ${stream} backpressure and removes listeners on ${failure ? "failure" : "success"}`, async () => {
      const controller = new AbortController();
      const disabled = new Set<string>();
      const writes: string[] = [];
      const pending = Promise.withResolvers<void>();
      const observedWriter = pending.promise.catch(() => {});
      const started = Promise.withResolvers<void>();
      const sink = { write(bytes: Uint8Array) {
        writes.push(new TextDecoder().decode(bytes));
        started.resolve();
        if (writes.length === 1) return pending.promise;
      } };
      const context = {
        args: stream === "stdout" ? [] : ["-n", "missing", ":", "other"],
        signal: controller.signal, stdout: sink, stderr: sink,
      } as unknown as CommandContext;
      const command = createEnableCommand({ builtins: new Set([":", "echo"]), disabled });
      let outcome: unknown = "pending";
      const execution = Promise.resolve(command.execute(context)).then(
        result => { outcome = result; },
        error => { outcome = error; },
      );
      try {
        await started.promise;
        await setImmediate();
        assert.equal(outcome, "pending");
        assert.equal(writes.length, 1, "only one write may be pending");
        assert.equal(disabled.size, 0, "subsequent operands must wait for output");
        const reason = new Error("writer failed");
        if (failure) pending.reject(reason);
        else pending.resolve();
        await execution;
        assert.equal(getEventListeners(controller.signal, "abort").length, 0);
        if (failure) {
          assert.equal(outcome, reason);
          assert.equal(writes.length, 1);
          assert.equal(disabled.size, 0);
        } else {
          assert.deepEqual(outcome, { exitCode: stream === "stdout" ? 0 : 1 });
          assert.deepEqual(writes, stream === "stdout"
            ? ["enable :\n", "enable echo\n"]
            : ["enable: missing: not a shell builtin\n", "enable: other: not a shell builtin\n"]);
          assert.deepEqual([...disabled], stream === "stdout" ? [] : [":"]);
        }
      } finally {
        pending.resolve();
        await observedWriter;
        await execution;
      }
    });
  }
}

test("enable preserves the cumulative UTF-8 output limit on stdout and stderr", async () => {
  for (const diagnostic of [false, true]) {
    const writes: string[] = [];
    const first = diagnostic ? "enable: é: not a shell builtin\n" : "enable :\n";
    const sink = { write(bytes: Uint8Array) { writes.push(new TextDecoder().decode(bytes)); } };
    const command = createEnableCommand({ builtins: new Set(diagnostic ? [":"] : [":", "é"]),
      limits: { maxOutputBytes: new TextEncoder().encode(first).length },
    });
    const context = { args: diagnostic ? ["é", "other"] : [],
      signal: new AbortController().signal, stdout: sink, stderr: sink,
    } as unknown as CommandContext;
    await assert.rejects(async () => command.execute(context), /output limit/);
    assert.deepEqual(writes, [first]);
  }
});
