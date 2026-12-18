import assert from "node:assert/strict";
import { test } from "node:test";
import { createGetoptsInput, createGetoptsState, scanGetopts } from "../../../src/shell/getopts.js";
import { options } from "./helpers.js";

for (const cached of [false, true]) {
  test(`getopts scans an argument suffix with relative cursors (${cached ? "cached" : "direct"})`, async () => {
    const args = ["ignored\0prefix", "-ab", "value"];
    const controls = options({ maxArguments: 2 });
    const input = cached ? await createGetoptsInput(args, undefined, controls.work, 1) : args;
    const scanOptions = { ...controls, argumentOffset: cached ? 0 : 1 };
    const first = await scanGetopts(createGetoptsState(), "ab:", input, scanOptions);
    assert.equal(first.option, "a");
    assert.equal(first.optind, 1);
    const second = await scanGetopts(first.state, "ab:", input, scanOptions);
    assert.equal(second.option, "b");
    assert.equal(second.optind, 3);
    assert.deepEqual(second.argument, { kind: "set", value: "value" });
    assert.deepEqual(second.argumentSource, { index: 1, offset: 0 });
    assert.equal((await scanGetopts(second.state, "ab:", input, scanOptions)).status, 1);
    const attached = await scanGetopts(createGetoptsState(), "a:", input, scanOptions);
    assert.deepEqual(attached.argument, { kind: "set", value: "b" });
    assert.deepEqual(attached.argumentSource, { index: 0, offset: 2 });
  });
}

test("getopts suffix validation checks every operand and its bounds", async () => {
  const controls = options();
  await assert.rejects(scanGetopts(createGetoptsState(), "a", ["prefix", "-a", "bad\0"], { ...controls, argumentOffset: 1 }), { code: "INVALID_INPUT" });
  await assert.rejects(scanGetopts(createGetoptsState(), "a", ["prefix", "-a", "-a"], { ...options({ maxArguments: 1 }), argumentOffset: 1 }), { code: "ARGUMENT_LIMIT" });
  for (const argumentOffset of [-1, 0.5, 3]) {
    await assert.rejects(scanGetopts(createGetoptsState(), "a", ["prefix", "-a"], { ...controls, argumentOffset }), { code: "INVALID_INPUT" });
    await assert.rejects(createGetoptsInput(["prefix", "-a"], undefined, controls.work, argumentOffset), { code: "INVALID_INPUT" });
  }
});
