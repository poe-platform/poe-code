import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createLocaleCommand } from "./index.js";
import { writeOutput } from "./output.js";

function invocation(args: string[]) {
  const controller = new AbortController();
  const writes: { stream: string; text: string }[] = [];
  let live = 0;
  const context: CommandContext = {
    command: "locale", args: createCommandArguments(args).args, cwd: "/", env: { LC_ALL: "C" },
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write(bytes) { writes.push({ stream: "stdout", text: new TextDecoder().decode(bytes) }); } },
    stderr: { async write(bytes) { writes.push({ stream: "stderr", text: new TextDecoder().decode(bytes) }); } },
    signal: controller.signal,
    memoryBudget: { reserve(bytes) {
      live += bytes;
      return () => { live -= bytes; assert.ok(live >= 0); };
    } },
  };
  return { context, controller, writes, live: () => live };
}

for (const env of [{ LC_ALL: "C" }, { LC_ALL: "missing" }]) {
  test(`locale stops after cancellation in a diagnostic sink (${env.LC_ALL})`, async () => {
    const run = invocation(["unknown", "charmap"]);
    const reason = { cancelled: "diagnostic" };
    const stderr = run.context.stderr;
    await assert.rejects(async () => createLocaleCommand().execute({
      ...run.context, env,
      stderr: { async write(bytes) {
        await stderr.write(bytes);
        run.controller.abort(reason);
      } },
    }), error => error === reason);
    assert.deepEqual(run.writes, [{ stream: "stderr", text: env.LC_ALL === "C"
      ? 'locale: unknown name "unknown"\n'
      : "locale: Cannot set LC_CTYPE to default locale: No such file or directory\n" }]);
    assert.equal(run.live(), 0);
  });
}

for (const stream of ["stdout", "stderr"] as const) {
  for (const outcome of ["abort", "failure"] as const) {
    test(`locale propagates ${outcome} during a pending ${stream} write`, async t => {
      const run = invocation(stream === "stdout" ? ["charmap", "unknown"] : ["unknown", "charmap"]);
      const reason = { stream, outcome };
      let start!: () => void;
      const started = new Promise<void>(resolve => { start = resolve; });
      let release!: () => void;
      let fail!: (reason: unknown) => void;
      const pending = new Promise<void>((resolve, reject) => { release = resolve; fail = reject; });
      const encode = t.mock.method(TextEncoder.prototype, "encodeInto");
      const sink = run.context[stream];
      const execution = createLocaleCommand().execute({
        ...run.context,
        [stream]: { write(bytes: Uint8Array) {
          void sink.write(bytes);
          start();
          return pending;
        } },
      });
      const checked = assert.rejects(async () => execution, error => error === reason);
      try {
        await started;
        assert.equal(run.writes.length, 1);
        assert.ok(run.live() > 0);
        const encoded = encode.mock.callCount();
        if (outcome === "abort") {
          run.controller.abort(reason);
          await checked;
          assert.ok(run.live() > 0, "the pending sink still owns its bytes");
          assert.equal(encode.mock.callCount(), encoded);
        } else {
          fail(reason);
        }
      } finally {
        release();
        await checked;
      }
      assert.equal(run.writes.length, 1);
      assert.equal(run.live(), 0);
    });
  }
}

test("locale preserves an already-aborted reason without staging output", async () => {
  const run = invocation(["charmap"]);
  const reason = { cancelled: "entry" };
  run.controller.abort(reason);
  await assert.rejects(async () => createLocaleCommand().execute(run.context), error => error === reason);
  assert.deepEqual(run.writes, []);
  assert.equal(run.live(), 0);
});

test("locale propagates a synchronous sink failure and releases staging", async () => {
  const run = invocation(["charmap"]);
  const reason = { failed: "sink" };
  await assert.rejects(async () => createLocaleCommand().execute({
    ...run.context, stdout: { write() { throw reason; } },
  }), error => error === reason);
  assert.equal(run.live(), 0);
});

test("locale stops reading empty output fragments after cancellation", async () => {
  const run = invocation([]);
  const reason = { cancelled: "empty fragment" };
  let continued = false;
  function* parts() {
    run.controller.abort(reason);
    yield "";
    continued = true;
  }
  await assert.rejects(writeOutput(run.context, run.context.stdout, parts()), error => error === reason);
  assert.equal(continued, false);
  assert.deepEqual(run.writes, []);
  assert.equal(run.live(), 0);
});

test("locale propagates cancellation when output generation finishes without bytes", async () => {
  const run = invocation([]);
  const reason = { cancelled: "empty output" };
  function* parts(): Generator<string> {
    run.controller.abort(reason);
    yield* [];
  }
  await assert.rejects(writeOutput(run.context, run.context.stdout, parts()), error => error === reason);
  assert.deepEqual(run.writes, []);
  assert.equal(run.live(), 0);
});
