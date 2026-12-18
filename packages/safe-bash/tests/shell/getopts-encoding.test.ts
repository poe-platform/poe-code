import assert from "node:assert/strict";
import { test } from "node:test";
import { createGetoptsInput, createGetoptsState, scanGetopts } from "../../src/shell/getopts.js";
import { ValueArena } from "../../src/shell/value-state.js";
import { options } from "./getopts/helpers.js";
import { runtimeSetup } from "./getopts/runtime/helpers.js";
import { setup } from "./helpers.js";

test("retained non-ASCII clusters encode and inspect each token only linearly", async context => {
  const encode = TextEncoder.prototype.encode;
  const charCodeAt = String.prototype.charCodeAt;
  let token = "";
  let encodedBytes = 0;
  let inspectedCharacters = 0;
  context.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, value?: string) {
    const bytes = encode.call(this, value);
    if (value === token) encodedBytes += bytes.length;
    return bytes;
  });
  context.mock.method(String.prototype, "charCodeAt", function (this: string, index: number) {
    if (this === token) inspectedCharacters++;
    return charCodeAt.call(this, index);
  });
  for (const count of [16, 32, 64, 128]) {
    const argument = `étude${"x".repeat(4096)}`;
    token = `-${"a".repeat(count)}b${argument}`;
    encodedBytes = 0;
    inspectedCharacters = 0;
    const input = await createGetoptsInput([token], undefined, options().work);
    let state = createGetoptsState();
    for (let index = 0; index <= count; index++) {
      const result = await scanGetopts(state, "ab:", input, options());
      assert.equal(result.option, index === count ? "b" : "a");
      if (index === count) {
        assert.deepEqual(result.argument, { kind: "set", value: argument });
        assert.deepEqual(result.argumentSource, { index: 0, offset: count + 2 });
      }
      state = result.state;
    }
    assert.equal((await scanGetopts(state, "ab:", input, options())).status, 1);
    context.diagnostic(JSON.stringify({ count, encodedBytes, inspectedCharacters }));
    assert.ok(encodedBytes <= Buffer.byteLength(token), "encode the retained token at most once");
    assert.ok(inspectedCharacters <= 8 * token.length, "do not rescan the full token for cursor bounds");
  }
});

test("public getopts reuses a long accented cluster and invalidates it on positional replacement", async context => {
  const encode = TextEncoder.prototype.encode;
  const argument = `étude${"x".repeat(4096)}`;
  const token = `-${"a".repeat(128)}b${argument}`;
  let encodedBytes = 0;
  context.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, value?: string) {
    const bytes = encode.call(this, value);
    if (value === token) encodedBytes += bytes.length;
    return bytes;
  });
  const { shell } = setup({ limits: { maxExpansionBytes: 1_000_000 } });
  try {
    const result = await shell.exec(`set -- ${token}; count=0
while getopts ab: opt; do ((++count)); done
say "$count:$OPTIND"
OPTIND=1; getopts ab: opt
set -- -ac雪; getopts ac: opt; say "$opt:$OPTARG:$OPTIND"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "129:2\nc:雪:2\n");
    assert.ok(encodedBytes <= 4 * Buffer.byteLength(token), `bounded encoding work: ${encodedBytes}`);
  } finally { await shell.dispose(); }
});

test("cached byte clusters preserve invalid UTF-8 OPTARG bytes", async () => {
  const { shell } = runtimeSetup({ limits: { maxExpansionBytes: 4096 } });
  try {
    const result = await shell.exec("set -- $'-ab\\xff\\x80'; getopts ab: opt; getopts ab: opt; printf '%s' \"$OPTARG\"");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(255, 128));
  } finally { await shell.dispose(); }
});

test("retained token storage is charged and released with its input", async () => {
  const arena = new ValueArena(100_000, 100, () => undefined);
  const scope = arena.scope();
  const token = `-ab${"é".repeat(128)}`;
  const input = await createGetoptsInput([token, token], scope, options().work);
  const before = arena.usage.bytes;
  const first = await scanGetopts(createGetoptsState(), "ab:", input, options());
  const retained = arena.usage.bytes;
  assert.ok(retained >= before + Buffer.byteLength(token), "retained byte representation must be accounted for");
  const second = await scanGetopts(first.state, "ab:", input, options());
  assert.equal(arena.usage.bytes, retained, "cursor advances must reuse the allocation");
  const third = await scanGetopts(second.state, "ab:", input, options());
  assert.equal(third.option, "a");
  assert.equal(arena.usage.bytes, retained, "moving to another token must release the old allocation");
  scope.close();
  assert.deepEqual(arena.usage, { bytes: 0, slots: 0 });
});

test("token allocation is admitted before encoding and failed conversion releases it", async context => {
  const encode = TextEncoder.prototype.encode;
  const token = "-abé";
  let encodingCalls = 0;
  const failure = new Error("encoding failed");
  context.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, value?: string) {
    if (value === token) { encodingCalls++; throw failure; }
    return encode.call(this, value);
  });
  for (const maximumBytes of [400, 4096]) {
    const arena = new ValueArena(maximumBytes, 100, () => undefined);
    const scope = arena.scope();
    try {
      const input = await createGetoptsInput([token], scope, options().work);
      const before = arena.usage;
      await assert.rejects(scanGetopts(createGetoptsState(), "ab:", input, options()),
        error => maximumBytes === 400 ? error instanceof Error && error.name === "ShellLimitError" : error === failure);
      assert.deepEqual(arena.usage, before);
      assert.equal(encodingCalls, maximumBytes === 400 ? 0 : 1);
    } finally { scope.close(); }
    assert.deepEqual(arena.usage, { bytes: 0, slots: 0 });
  }
});
