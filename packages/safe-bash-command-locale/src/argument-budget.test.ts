import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createLocaleCommand } from "./index.js";

function invocation(args: string[]) {
  const output = { stdout: "", stderr: "" };
  const context: CommandContext = {
    command: "locale",
    args: createCommandArguments(args).args,
    cwd: "/",
    env: {},
    fs: createMemoryFuseFileSystem(),
    stdin: createBytePipe().readable,
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  };
  return { context, output };
}

const budgetError = "locale: argument budget exceeded\n";

test("locale rejects an oversized argument without encoding it", async t => {
  const { context, output } = invocation(["éé"]);
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  assert.deepEqual(await createLocaleCommand({ limits: { maxArgumentBytes: 1 } }).execute(context), { exitCode: 1 });
  assert.deepEqual(output, { stdout: "", stderr: budgetError });
  assert.ok(encode.mock.calls.every(call => call.arguments[0] !== "éé"));
});

test("locale counts exact and cumulative argument byte limits", async () => {
  for (const [args, maxArgumentBytes, accepted] of [
    [["-a"], 2, true],
    [["-k", "charmap"], 8, false],
    [["-k", "charmap"], 9, true],
  ] as const) {
    const { context, output } = invocation([...args]);
    const result = await createLocaleCommand({ limits: { maxArgumentBytes } }).execute(context);
    assert.equal(result.exitCode, accepted ? 0 : 1);
    assert.equal(output.stderr, accepted ? "" : budgetError);
    assert.equal(output.stdout.length > 0, accepted);
  }
});

test("locale counts UTF-8 widths and replacement bytes for lone surrogates", async () => {
  for (const operand of ["x", "\u007f", "\u0080", "éé", "\u07ff", "\u0800", "\uffff", "😀", "\ud800", "\udc00", "\ud800x", "\ud800\ud800", "\udc00\ud800", "\ud800😀"]) {
    const bytes = new TextEncoder().encode(operand).byteLength;
    // -a ignores operands after argument admission, so acceptance is observable.
    for (const maxArgumentBytes of [bytes + 1, bytes + 2]) {
      const { context, output } = invocation(["-a", operand]);
      const result = await createLocaleCommand({ limits: { maxArgumentBytes } }).execute(context);
      assert.equal(result.exitCode, maxArgumentBytes === bytes + 2 ? 0 : 1, JSON.stringify(operand));
      assert.equal(output.stderr, maxArgumentBytes === bytes + 2 ? "" : budgetError);
    }
  }
});

test("locale stops reading argument characters once the quota is exceeded", async t => {
  const operand = "é".repeat(4096);
  const { context, output } = invocation([operand]);
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const codePointAt = t.mock.method(String.prototype, "codePointAt");
  const charCodeAt = t.mock.method(String.prototype, "charCodeAt");
  await createLocaleCommand({ limits: { maxArgumentBytes: 1 } }).execute(context);
  assert.equal(output.stderr, budgetError);
  assert.ok(encode.mock.calls.every(call => call.arguments[0] !== operand));
  const reads = [...codePointAt.mock.calls, ...charCodeAt.mock.calls].filter(call => call.this === operand);
  assert.ok(reads.length <= 2);
});

test("locale preserves unlimited arguments and cancellation", async () => {
  const { context, output } = invocation(["-a", "é".repeat(4096)]);
  assert.deepEqual(await createLocaleCommand().execute(context), { exitCode: 0 });
  assert.equal(output.stderr, "");
  const reason = new Error("cancelled");
  await assert.rejects(async () => createLocaleCommand({ limits: { maxArgumentBytes: 1 } }).execute({
    ...context, signal: AbortSignal.abort(reason),
  }), error => error === reason);
});

test("locale awaits budget diagnostics and propagates sink failures", async () => {
  const { context } = invocation(["éé"]);
  const command = createLocaleCommand({ limits: { maxArgumentBytes: 1 } });
  let release!: () => void;
  const pendingWrite = new Promise<void>(resolve => { release = resolve; });
  let settled = false;
  const execution = Promise.resolve(command.execute({ ...context, stderr: { write: () => pendingWrite } }));
  void execution.then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);
  release();
  assert.deepEqual(await execution, { exitCode: 1 });
  const reason = new Error("sink closed");
  await assert.rejects(async () => command.execute({ ...context, stderr: { write: async () => { throw reason; } } }), error => error === reason);
});
