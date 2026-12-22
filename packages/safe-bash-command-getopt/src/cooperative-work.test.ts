import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createGetoptCommand, evalSyncGetopt } from "./index.js";
import { Budget, settings, type GetoptLimits } from "./internal.js";

const fs = createMemoryFuseFileSystem();
after(() => fs.destroy());
const context: CommandContext = {
  command: "getopt", args: [], cwd: "/", env: {}, fs, stdin: toByteSource(""),
  stdout: { async write() { assert.fail("unexpected stdout"); } },
  stderr: { async write() { assert.fail("unexpected stderr"); } },
  signal: new AbortController().signal,
};

test("work steps stay synchronous between cooperative turns", async () => {
  const budget = new Budget(context, settings({}), context.signal);
  for (let turn = 0; turn < 2; turn++) {
    for (let step = 0; step < 1023; step++) assert.equal(budget.step(), undefined);
    const pending = budget.step();
    assert.ok(pending instanceof Promise);
    await pending;
  }
});

test("every step checks cancellation and work, including between yields", async () => {
  const caller = new AbortController();
  const budget = new Budget(context, settings({ limits: { maxWork: 1 } }), caller.signal);
  await budget.step();
  await assert.rejects(async () => budget.step(), /work limit exceeded/);
  await budget.step(1, true);
  const reason = new Error("cancelled between turns");
  caller.abort(reason);
  await assert.rejects(async () => budget.step(1, true), error => error === reason);
});

test("a cooperative turn remains cancellable", async () => {
  const caller = new AbortController();
  const budget = new Budget(context, settings({}), caller.signal);
  const reason = new Error("cancelled during yield");
  const pending = budget.step(1024);
  assert.ok(pending instanceof Promise);
  caller.abort(reason);
  await assert.rejects(pending, error => error === reason);
});

for (const stop of [1, 255, 256, 1023, 1024, 1025, 4096, 8192]) {
  test(`argument admission stops at deterministic step ${stop}`, async t => {
    const caller = new AbortController();
    const reason = new Error("cancelled during argument admission");
    let steps = 0;
    const step = Budget.prototype.step;
    t.mock.method(Budget.prototype, "step", function (this: Budget, ...args: Parameters<Budget["step"]>) {
      if (++steps === stop) caller.abort(reason);
      return step.apply(this, args);
    });
    await assert.rejects(async () => createGetoptCommand().execute({
      ...context, args: ["-o", "", "--", "'".repeat(8192)], signal: caller.signal,
    }), error => error === reason);
    assert.equal(steps, stop);
  });
}

for (const stop of [1, 1024, 2048, 2049, 4096]) {
  test(`quoting stops at deterministic step ${stop} without publishing a partial operand`, async t => {
    const caller = new AbortController();
    const reason = new Error("cancelled during quoting");
    const chunks: Uint8Array[] = [];
    let steps = 0;
    const step = Budget.prototype.step;
    t.mock.method(Budget.prototype, "step", function (this: Budget, ...args: Parameters<Budget["step"]>) {
      if (chunks.length && ++steps === stop) caller.abort(reason);
      return step.apply(this, args);
    });
    await assert.rejects(async () => createGetoptCommand().execute({
      ...context, args: ["-o", "", "--", "'".repeat(2048)], signal: caller.signal,
      stdout: { async write(bytes) { chunks.push(bytes); } },
    }), error => error === reason);
    assert.equal(steps, stop);
    assert.deepEqual(chunks.map(bytes => new TextDecoder().decode(bytes)), [" --"]);
  });
}

for (const mode of ["pre-abort", "microtask", "sink abort", "sink failure"] as const) {
  test(`direct invocation preserves ${mode} and partial owned output`, async () => {
    const caller = new AbortController();
    const reason = new Error(mode);
    const chunks: Uint8Array[] = [];
    if (mode === "pre-abort") caller.abort(reason);
    if (mode === "microtask") queueMicrotask(() => caller.abort(reason));
    await assert.rejects(async () => createGetoptCommand().execute({
      ...context, args: ["-o", "", "--", "'".repeat(2048)], signal: caller.signal,
      stdout: {
        async write() { assert.fail("use owned output"); },
        ownedOutput: { consumerClosed: context.signal, async write(bytes) {
          chunks.push(bytes);
          if (mode === "sink abort") caller.abort(reason);
          if (mode === "sink failure") throw reason;
        } },
      },
    }), error => error === reason);
    assert.deepEqual(chunks.map(bytes => new TextDecoder().decode(bytes)),
      mode.startsWith("sink") ? [" --"] : []);
  });
}

for (const [limits, expected, diagnostic] of [
  [{ maxWork: 1 }, [], "work limit exceeded"],
  [{ maxArgumentBytes: 2 }, [], "argument bytes limit exceeded"],
  [{ maxInputBytes: 5 }, [], "input bytes limit exceeded"],
  [{ maxBufferedBytes: 1 }, [], "buffered bytes limit exceeded"],
  [{ maxBufferedBytes: 668 }, [" --"], "buffered bytes limit exceeded"],
  [{ maxOutputBytes: 3 }, [" --"], "output bytes limit exceeded"],
  [{ maxOutputBytes: 6 }, [" --"], "output bytes limit exceeded"],
  [{ maxOutputBytes: 10 }, [" --", " ''\\'''"], "output bytes limit exceeded"],
] satisfies [Partial<GetoptLimits>, string[], string][]) {
  test(`quota ${JSON.stringify(limits)} preserves complete writes and diagnostics`, async () => {
    const chunks: Uint8Array[] = [];
    let stderr = "";
    const result = await createGetoptCommand({ limits }).execute({
      ...context, args: ["-o", "", "--", "'", "tail"],
      stdout: { async write(bytes) { chunks.push(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 3);
    assert.deepEqual(chunks.map(bytes => new TextDecoder().decode(bytes)), expected);
    assert.equal(stderr, `getopt: ${diagnostic}\n`);
  });
}

test("diagnostic limits reject without publishing an oversized diagnostic", async () => {
  await assert.rejects(async () => createGetoptCommand({
    limits: { maxWork: 1, maxDiagnosticBytes: 5 },
  }).execute({ ...context, args: ["-o", "", "--", "value"] }), error => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors.map((item: Error) => item.message), [
      "work limit exceeded", "diagnostic bytes limit exceeded",
    ]);
    return true;
  });
});

test("quoting keeps one owned buffer per operand and the existing reservations", async t => {
  for (const shell of ["sh", "tcsh"]) {
    for (const operand of ["", "ordinary", "a'!\t\n é".repeat(150)]) {
      const args = ["-s", shell, "-o", "", "--", operand, "last"];
      const values = createCommandArguments(args);
      const chunks: Uint8Array[] = [];
      let retained = 0;
      const reservations: number[] = [];
      const retain = Budget.prototype.retain;
      const mock = t.mock.method(Budget.prototype, "retain", function (this: Budget, amount: number, diagnostic = false) {
        retain.call(this, amount, diagnostic);
        assert.equal(diagnostic, false);
        retained += amount;
        reservations.push(amount);
      });
      const result = await createGetoptCommand().execute({
        ...context, args: values.args, argumentValues: values,
        stdout: {
          async write() { assert.fail("use owned output"); },
          ownedOutput: { consumerClosed: context.signal, async write(bytes) { chunks.push(bytes); } },
        },
      });
      mock.mock.restore();
      assert.equal(result.exitCode, 0);
      assert.equal(chunks.length, 4, "separator, each operand, newline");
      assert.equal(new Set(chunks.map(bytes => bytes.buffer)).size, chunks.length);
      assert.equal(Buffer.concat(chunks).toString(), evalSyncGetopt(args, {}) + "\n");
      const admitted = args.reduce((sum, arg) => sum + Buffer.byteLength(arg), 0) * 8 + args.length * 64 + 256;
      assert.deepEqual(reservations, [admitted, 8, 8, ...chunks.flatMap(bytes => [bytes.length, -bytes.length])]);
      assert.equal(retained, admitted + 16, "all output reservations are released");
    }
  }
});
