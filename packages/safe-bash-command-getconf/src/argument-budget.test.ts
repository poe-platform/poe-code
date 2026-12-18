import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createGetconfCommand } from "./index.js";

function invocation(args: string[]) {
  const output = { stdout: "", stderr: "" };
  const context: CommandContext = {
    command: "getconf", args: createCommandArguments(args).args, cwd: "/", env: {},
    signal: new AbortController().signal,
    get fs(): never { return assert.fail("argument admission must not access the filesystem"); },
    get stdin(): never { return assert.fail("argument admission must not read stdin"); },
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, output };
}

const diagnostic = "getconf: argument budget exceeded\n";

test("getconf rejects oversized arguments before encoding or accessing data", async (t) => {
  const argument = "x".repeat(32);
  const { context, output } = invocation([argument]);
  Object.defineProperty(context, "stdout", {
    get(): never { return assert.fail("rejected arguments must not access stdout"); },
  });
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const encodeInto = t.mock.method(TextEncoder.prototype, "encodeInto");
  const codePointAt = t.mock.method(String.prototype, "codePointAt");
  const result = await createGetconfCommand({ limits: { maxArgumentBytes: 1 } }).execute(context);
  assert.deepEqual(result, { exitCode: 1 });
  assert.deepEqual(output, { stdout: "", stderr: diagnostic });
  assert.ok(!encode.mock.calls.some(call => call.arguments[0] === argument));
  assert.ok(!encodeInto.mock.calls.some(call => call.arguments[0] === argument));
  assert.deepEqual(codePointAt.mock.calls.filter(call => String(call.this) === argument)
    .map(call => call.arguments[0]), [0, 1]);
});

for (const [name, bytes] of [
  ["ARG_MAX", 7], ["é", 2], ["漢", 3], ["😀", 4],
  ["\ud800", 3], ["\udc00", 3], ["\ud800a", 4], ["a😀é", 7],
] as const) {
  test(`getconf counts UTF-8 bytes for ${JSON.stringify(name)}`, async () => {
    for (const limit of [bytes - 1, bytes]) {
      const { context, output } = invocation([name]);
      const result = await createGetconfCommand({
        limits: { maxArgumentBytes: limit }, variables: { [name]: "2097152" },
      }).execute(context);
      const admitted = limit === bytes;
      assert.deepEqual(result, { exitCode: admitted ? 0 : 1 });
      assert.deepEqual(output, {
        stdout: admitted ? "2097152\n" : "", stderr: admitted ? "" : diagnostic,
      });
    }
  });
}

test("getconf applies the byte budget across arguments", async () => {
  for (const limit of [8, 9]) {
    const { context, output } = invocation(["--", "ARG_MAX"]);
    const result = await createGetconfCommand({ limits: { maxArgumentBytes: limit } }).execute(context);
    assert.equal(result.exitCode, limit === 9 ? 0 : 1);
    assert.deepEqual(output, {
      stdout: limit === 9 ? "2097152\n" : "", stderr: limit === 9 ? "" : diagnostic,
    });
  }
});

test("getconf retains unbounded default and explicit Infinity without encoding arguments", async (t) => {
  const name = "😀".repeat(32);
  for (const limits of [undefined, { maxArgumentBytes: Infinity }]) {
    const { context, output } = invocation([name]);
    const encode = t.mock.method(TextEncoder.prototype, "encode");
    const result = await createGetconfCommand({ limits, variables: { [name]: "value" } }).execute(context);
    assert.deepEqual(result, { exitCode: 0 });
    assert.deepEqual(output, { stdout: "value\n", stderr: "" });
    assert.ok(!encode.mock.calls.some(call => call.arguments[0] === name));
    encode.mock.restore();
  }
});
