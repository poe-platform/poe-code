import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { type CommandContext } from "safe-bash-contracts";
import { createHostnameCommand } from "./index.js";

function invocation(args: string[]) {
  const output = { stdout: "", stderr: "" };
  const context: CommandContext = {
    command: "hostname", args, cwd: "/", env: { UID: "1000" },
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    get stdin(): never { return assert.fail("argument admission must not read stdin"); },
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, output };
}

const diagnostic = "hostname: argument budget exceeded\n";
const permissionDiagnostic = "hostname: you must be root to change the host name\n";

test("hostname rejects oversized arguments without encoding the operand or accessing the filesystem", async (t) => {
  const argument = "abcdefgh";
  const { context, output } = invocation([argument]);
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const encodeInto = t.mock.method(TextEncoder.prototype, "encodeInto");
  const codePointAt = t.mock.method(String.prototype, "codePointAt");
  Object.defineProperty(context, "fs", { value: new Proxy(context.fs, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value === "function") return () => assert.fail("rejected arguments must not call the filesystem");
      return value;
    },
  }) });
  const result = await createHostnameCommand({ limits: { maxArgumentBytes: 1 } }).execute(context);
  assert.deepEqual(result, { exitCode: 1 });
  assert.deepEqual(output, { stdout: "", stderr: diagnostic });
  assert.ok(!encode.mock.calls.some(call => call.arguments[0] === argument));
  assert.ok(!encodeInto.mock.calls.some(call => call.arguments[0] === argument));
  assert.ok(codePointAt.mock.calls.filter(call => call.this === argument).length < argument.length);
});

for (const [name, bytes] of [
  ["ab", 2], ["é", 2], ["漢", 3], ["😀", 4],
  ["\ud800", 3], ["\udc00", 3], ["\ud800a", 4], ["a😀é", 7],
] as const) {
  test(`hostname counts UTF-8 bytes for ${JSON.stringify(name)}`, async () => {
    for (const limit of [bytes - 1, bytes]) {
      const { context, output } = invocation([name]);
      const result = await createHostnameCommand({ limits: { maxArgumentBytes: limit } }).execute(context);
      assert.deepEqual(result, { exitCode: 1 });
      assert.deepEqual(output, { stdout: "", stderr: limit === bytes ? permissionDiagnostic : diagnostic });
    }
  });
}

test("hostname shares the byte budget across arguments without joining surrogate pairs", async () => {
  for (const [args, bytes] of [[["--", "é"], 4], [["\ud800", "\udc00"], 6]] as const) {
    for (const limit of [bytes - 1, bytes]) {
      const { context, output } = invocation([...args]);
      await createHostnameCommand({ limits: { maxArgumentBytes: limit } }).execute(context);
      assert.deepEqual(output, { stdout: "", stderr: limit < bytes ? diagnostic
        : args[0] === "--" ? permissionDiagnostic : "hostname: too many arguments\n" });
    }
  }
});

test("hostname leaves unlimited arguments unencoded", async (t) => {
  const name = "😀".repeat(32);
  for (const limits of [undefined, { maxArgumentBytes: Infinity }]) {
    const { context, output } = invocation([name]);
    const encode = t.mock.method(TextEncoder.prototype, "encode");
    assert.deepEqual(await createHostnameCommand({ limits }).execute(context), { exitCode: 1 });
    assert.deepEqual(output, { stdout: "", stderr: permissionDiagnostic });
    assert.ok(!encode.mock.calls.some(call => call.arguments[0] === name));
    encode.mock.restore();
  }
});

test("hostname preserves cancellation during argument accounting", async (t) => {
  const argument = "x".repeat(4096);
  const { context, output } = invocation([argument]);
  const controller = new AbortController();
  const reason = new Error("cancelled during argument accounting");
  const codePointAt = String.prototype.codePointAt;
  t.mock.method(String.prototype, "codePointAt", function (this: string, index: number) {
    if (this === argument && index === 1) controller.abort(reason);
    return codePointAt.call(this, index);
  });
  Object.defineProperty(context, "signal", { value: controller.signal });
  await assert.rejects(async () => createHostnameCommand({ limits: { maxArgumentBytes: 4096 } })
    .execute(context), error => error === reason);
  assert.deepEqual(output, { stdout: "", stderr: "" });
});
