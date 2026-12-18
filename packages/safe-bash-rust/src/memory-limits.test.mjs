import "./pdf-parser-tokens.test.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { RustWasmBash } from "./index.js";

for (const key of [
  "maxLoopIterations", "maxCommands", "maxOutputBytes", "maxFileSystemOperations",
  "maxPipelineStages", "maxSubstitutionDepth", "maxFunctionDepth", "maxExpansionFields",
  "maxExpansionBytes", "maxRedirects", "maxPathnameComponents", "maxInputBytes",
  "maxParseUnits", "maxSourceBytes", "maxVfsBytes", "maxBytes", "maxFileBytes", "maxFiles",
]) {
  test(`${key} saturates at the Wasm32 boundary and validates before native calls`, () => {
    const calls = [], shell = Object.create(RustWasmBash.prototype);
    shell.exports = { safe_bash_set_limit(...args) { calls.push(args.at(-1)); } };
    shell._allocBytes = () => { calls.push("allocate"); return { ptr: 0, len: 0 }; };
    shell._freeBytes = () => {};
    for (const value of [-1, 0.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, "12", null]) {
      assert.throws(() => shell.setLimits({ maxMemoryBytes: 42, [key]: value }), {
        name: "RangeError", message: `${key} must be a nonnegative safe integer`,
      });
    }
    assert.deepEqual(calls, []);
    shell.setLimits({ [key]: undefined });
    assert.deepEqual(calls, []);
    for (const value of [0, 42, 0xffffffff, 2 ** 32, 2 ** 32 + 1, Number.MAX_SAFE_INTEGER]) {
      shell.setLimits({ [key]: value });
    }
    assert.deepEqual(calls, [0, 42, 0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff].flatMap(value => ["allocate", value]));
  });
}

test("Wasm memory limits reject invalid values and preserve zero without integer wrapping", () => {
  const calls = [], shell = Object.create(RustWasmBash.prototype);
  shell.exports = { safe_bash_set_limit(...args) { calls.push(args.at(-1)); } };
  shell._allocBytes = () => ({ ptr: 0, len: 0 });
  shell._freeBytes = () => {};
  for (const value of [-1, 0.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1, "12", null]) {
    assert.throws(() => shell.setLimits({ maxMemoryBytes: value }), /maxMemoryBytes/);
  }
  assert.deepEqual(calls, []);
  shell.setLimits({ maxMemoryBytes: undefined });
  for (const value of [0, 42, 2 ** 32, Number.MAX_SAFE_INTEGER, Infinity]) shell.setLimits({ maxMemoryBytes: value });
  assert.deepEqual(calls, [0, 42, 0xffffffff, 0xffffffff, 0xffffffff]);
});
