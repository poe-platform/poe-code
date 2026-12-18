import assert from "node:assert/strict";
import { test } from "node:test";
import { scheduleTurn } from "safe-bash-contracts/yield";
import { parseEnvOptions } from "./commands/env-split.js";

test("env splitting checks the owner during expansion and preserves its reason", async () => {
  const reason = { budget: "denied" };
  let reads = 0;
  let checks = 0;
  const environment = { get VALUE() { reads++; return "value"; } };
  await assert.rejects(parseEnvOptions(["-S", "${VALUE} ".repeat(12)], environment,
    new AbortController().signal, undefined, {}, undefined, () => {
      checks++;
      if (reads === 3) throw reason;
    }), error => error === reason);
  assert.equal(reads, 3);
  assert.ok(checks > 3);
});

test("env splitting yields while accounting one long value", async () => {
  const controller = new AbortController();
  const reason = { cancelled: true };
  let checks = 0;
  const pending = parseEnvOptions(["-S", "x".repeat(16384)], {}, controller.signal,
    undefined, {}, undefined, () => {
      if (++checks === 3) scheduleTurn(() => controller.abort(reason));
    });
  await assert.rejects(pending, error => error === reason);
  assert.ok(checks < 100);
});

test("env yields before emitting a long expansion diagnostic", async () => {
  const controller = new AbortController();
  const reason = { cancelled: "debug" };
  let output = "";
  await assert.rejects(parseEnvOptions(["-v", "-S", "${VALUE}"], { get VALUE() {
    scheduleTurn(() => controller.abort(reason));
    return "x".repeat(8192);
  } }, controller.signal, undefined, {}, async text => { output += text; }), error => error === reason);
  assert.equal(output, "");
});
