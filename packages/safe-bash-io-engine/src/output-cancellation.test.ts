import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { output, outputRange } from "./internal.js";
import { write } from "./commands/text-programs/shared.js";

const writers = {
  output: (context: CommandContext) => output(context, "abc"),
  outputRange: (context: CommandContext) => outputRange(context, new TextEncoder().encode("abc trailing"), 3),
  write: (context: CommandContext) => write(context, "abc"),
};

for (const [name, emit] of Object.entries(writers)) {
  for (const method of ["writeSync", "writeRangeSync"] as const) {
    for (const mode of ["abort", "pre-aborted", "success", "fallback"] as const) {
      test(`${name} ${method}: ${mode}`, async () => {
        const controller = new AbortController();
        const reason = { cancellation: "sink stopped" };
        const calls: string[] = [];
        const accepted: Uint8Array[] = [];
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        const context = {
          signal: controller.signal,
          stdout: {
            [method](chunk: Uint8Array, length = chunk.length) {
              calls.push(method);
              if (mode === "fallback") return false;
              accepted.push(chunk.slice(0, length));
              if (mode === "abort") controller.abort(reason);
              return true;
            },
            write(chunk: Uint8Array) {
              calls.push("write");
              accepted.push(chunk);
              return pending;
            },
          },
        } as unknown as CommandContext;

        if (mode === "pre-aborted") controller.abort(reason);
        if (mode === "abort" || mode === "pre-aborted") {
          await assert.rejects(async () => emit(context), error => error === reason);
          await assert.rejects(async () => emit(context), error => error === reason);
          assert.deepEqual(calls, mode === "abort" ? [method] : []);
          assert.equal(Buffer.concat(accepted).toString(), mode === "abort" ? "abc" : "");
          return;
        }

        const result = emit(context);
        if (mode === "success") {
          assert.equal(Reflect.get(result, Symbol.for("safe-bash.syncResolved")), true);
          assert.deepEqual(calls, [method]);
        } else {
          let completed = false;
          void result.then(() => { completed = true; });
          await Promise.resolve();
          assert.equal(completed, false);
          assert.deepEqual(calls, [method, "write"]);
          release();
        }
        await result;
        assert.equal(Buffer.concat(accepted).toString(), "abc");
      });
    }
  }

  test(`${name} propagates cancellation from an async sink`, async () => {
    const controller = new AbortController();
    const reason = { cancellation: "async sink stopped" };
    const accepted: Uint8Array[] = [];
    const context = {
      signal: controller.signal,
      stdout: {
        async write(chunk: Uint8Array) {
          accepted.push(chunk);
          controller.abort(reason);
        },
      },
    } as unknown as CommandContext;
    await assert.rejects(async () => emit(context), error => error === reason);
    await assert.rejects(async () => emit(context), error => error === reason);
    assert.equal(accepted.length, 1);
    assert.equal(Buffer.concat(accepted).toString(), "abc");
  });
}
