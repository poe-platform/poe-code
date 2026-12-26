import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createSortCommand } from "./index.js";
import { SortWork } from "./work.js";

function context(input: string): CommandContext & { output: Uint8Array[] } {
  const output: Uint8Array[] = [];
  return {
    command: "sort", args: ["-n", "-S64M"], fs: createMemoryFuseFileSystem(), cwd: "/", env: { LC_ALL: "C" },
    signal: new AbortController().signal, stdin: toByteSource(input), output,
    stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } },
    stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
    onInternalError(error) { throw error; },
  };
}

test("resident numeric comparisons avoid per-comparison promise chains", async t => {
  const count = 1000;
  const values = Array.from({ length: count }, (_, i) => (Math.imul(i + 1, 48271) >>> 0) % count);
  const ctx = context(values.join("\n") + "\n");
  const opened = ctx.fs.createAnonymous = t.mock.fn(ctx.fs.createAnonymous!);
  let promises = 0;
  const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
  try {
    hook.enable();
    const result = await createSortCommand().execute(ctx);
    hook.disable();
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(ctx.output).toString(), values.sort((a, b) => a - b).join("\n") + "\n");
    assert.equal(opened.mock.callCount(), 0);
    // Input/output own async lifetimes, but comparisons should usually be synchronous.
    assert.ok(promises < 100_000, `created ${promises} promises for ${count} resident records`);
  } finally { hook.disable(); }
});

for (const failure of ["scheduled cancellation", "checkpoint rejection"] as const) {
  test(`resident numeric sorting preserves ${failure}`, async t => {
    const ctx = context("");
    const controller = new AbortController(), reason = new FsError("EIO");
    const errors: Uint8Array[] = [];
    let inputFinished = false;
    const charge = SortWork.prototype.charge;
    if (failure === "checkpoint rejection") {
      t.mock.method(SortWork.prototype, "charge", function (this: SortWork, units?: number) {
        if (inputFinished && units !== undefined && units > 1) return Promise.reject(reason);
        return charge.call(this, units);
      });
    }
    const input = Array.from({ length: 1000 }, (_, i) => 1000 - i).join("\n") + "\n";
    const stdin = (async function* () {
      yield Buffer.from(input);
      inputFinished = true;
      if (failure === "scheduled cancellation") setImmediate(() => controller.abort(reason));
    })();
    const pending = Promise.resolve(createSortCommand().execute({
      ...ctx, stdin, signal: controller.signal,
      stderr: { async write(bytes) { errors.push(new Uint8Array(bytes)); } },
    }));
    if (failure === "scheduled cancellation") await assert.rejects(pending, error => error === reason);
    else {
      assert.equal((await pending).exitCode, 2);
      assert.equal(Buffer.concat(errors).toString(), "sort: EIO: input/output error\n");
    }
    assert.equal(inputFinished, true);
    assert.equal(ctx.output.length, 0);
  });
}
