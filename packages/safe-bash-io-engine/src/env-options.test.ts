import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEnvOptions } from "./commands/env-split.js";

test("env accepts unique long-option prefixes and preserves option values", async () => {
  for (const args of [
    ["--ignore-env", "--un=HOME", "--nu", "X=1"],
    ["--ignore-environment", "--unset", "HOME", "--null", "X=1"],
  ]) {
    const result = await parseEnvOptions(args, {}, new AbortController().signal);
    assert.deepEqual([...result.flags], ["i", "u", "0"]);
    assert.deepEqual([...result.values], [["u", ["HOME"]]]);
    assert.deepEqual(result.operands, ["X=1"]);
  }
});

test("env abbreviated options retain validation and operand boundaries", async () => {
  for (const [args, message] of [
    [["--un"], "option '--un' requires an argument"],
    [["--nu=yes"], "option '--nu' does not take an argument"],
    [["--unknown"], "unrecognized option '--unknown'"],
    [["--=x"], "unrecognized option '--=x'"],
  ] as const) {
    await assert.rejects(parseEnvOptions(args, {}, new AbortController().signal), { message });
  }
  const result = await parseEnvOptions(["--sp=--ignore-env X=1 env --un=HOME"], {}, new AbortController().signal);
  assert.deepEqual([...result.flags], ["i"]);
  assert.deepEqual(result.operands, ["X=1", "env", "--un=HOME"]);
});
