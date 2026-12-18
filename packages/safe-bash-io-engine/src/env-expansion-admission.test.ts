import assert from "node:assert/strict";
import { test } from "node:test";
import { createCommandArguments } from "safe-bash-contracts/command";
import { scheduleTurn } from "safe-bash-contracts/yield";
import { parseEnvOptions } from "./commands/env-split.js";
import { encoder } from "./internal.js";

for (const raw of [false, true]) {
  for (const debug of [false, true]) {
    for (const value of ["x".repeat(32), "é".repeat(32), "é".repeat(16)]) {
      test(`env denies expansion before encoding (${raw ? "raw" : "text"}, debug=${debug}, ${value.length} ${value[0]})`, async t => {
        const args = createCommandArguments([...(debug ? ["-v"] : []), "-S"]);
        const incoming = args.withValues([...args.values, raw ? encoder.encode("${X}") : "${X}"]);
        const encode = t.mock.method(encoder, "encode");
        await assert.rejects(parseEnvOptions(incoming.args, { X: value }, new AbortController().signal,
          incoming, { bytes: 24 }, async () => {}), /split-string byte limit exceeded/);
        assert.equal(encode.mock.calls.filter(call => call.arguments[0] === value).length, 0);
      });
    }
  }
}

for (const value of ["abc", "é", "😀", "\ud800", "\udc00", "a".repeat(4095) + "😀"]) {
  test(`raw env expansion admits exact UTF-8 bytes (${value.length} code units)`, async () => {
    const expected = encoder.encode(value);
    const incoming = createCommandArguments(["-S"]).withValues(["-S", encoder.encode("${X}")]);
    const parsed = await parseEnvOptions(incoming.args, { X: value }, new AbortController().signal,
      incoming, { bytes: 4 + expected.length });
    assert.deepEqual(parsed.operandValues?.bytes(0), expected);
    await assert.rejects(parseEnvOptions(incoming.args, { X: value }, new AbortController().signal,
      incoming, { bytes: 3 + expected.length }), /split-string byte limit exceeded/);
  });
}

test("raw env expansions share the remaining allowance without double charging", async t => {
  const incoming = createCommandArguments(["-S"]).withValues(["-S", encoder.encode("${X}${X}")]);
  const encode = t.mock.method(encoder, "encode");
  await assert.rejects(parseEnvOptions(incoming.args, { X: "é" }, new AbortController().signal,
    incoming, { bytes: 11 }), /split-string byte limit exceeded/);
  assert.equal(encode.mock.calls.filter(call => call.arguments[0] === "é").length, 1);
  const parsed = await parseEnvOptions(incoming.args, { X: "é" }, new AbortController().signal,
    incoming, { bytes: 12 });
  assert.deepEqual(parsed.operandValues?.bytes(0), Uint8Array.of(195, 169, 195, 169));
});

test("raw env empty and missing variables consume no expansion bytes", async () => {
  const incoming = createCommandArguments(["-S"]).withValues(["-S", encoder.encode("${X} ${Y}")]);
  const parsed = await parseEnvOptions(incoming.args, { X: "" }, new AbortController().signal,
    incoming, { bytes: 9 });
  assert.deepEqual(parsed.operands, [""]);
  assert.deepEqual(parsed.operandValues?.bytes(0), new Uint8Array());
});

test("raw env rejects NUL before encoding the expansion", async t => {
  const incoming = createCommandArguments(["-S"]).withValues(["-S", encoder.encode("${X}")]);
  const encode = t.mock.method(encoder, "encode");
  await assert.rejects(parseEnvOptions(incoming.args, { X: "a\0b" }, new AbortController().signal,
    incoming), /NUL is not supported/);
  assert.equal(encode.mock.calls.filter(call => call.arguments[0] === "a\0b").length, 0);
});

test("raw env yields during expansion admission before encoding", async t => {
  const incoming = createCommandArguments(["-S"]).withValues(["-S", encoder.encode("${X}")]);
  const controller = new AbortController();
  const reason = { cancelled: "expansion admission" };
  const value = "é".repeat(8192);
  const encode = t.mock.method(encoder, "encode");
  await assert.rejects(parseEnvOptions(incoming.args, { get X() {
    scheduleTurn(() => controller.abort(reason));
    return value;
  } }, controller.signal, incoming), error => error === reason);
  assert.equal(encode.mock.calls.filter(call => call.arguments[0] === value).length, 0);
});
