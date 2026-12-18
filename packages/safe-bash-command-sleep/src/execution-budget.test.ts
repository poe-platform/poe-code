import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { CommandFailure } from "safe-bash-calendar-engine/time-env/shared";
import { createSleepCommand } from "./index.js";

for (const reason of [{ denied: true }, false, new CommandFailure("budget")]) {
  test(`sleep observes the budget before rearming a timer: ${String(reason)}`, async () => {
    const values = createCommandArguments([".002"]);
    const callbacks: (() => void)[] = [];
    let clocks = 0, denied = false, diagnostics = "";
    const pending = Promise.resolve(createSleepCommand({ maxTimerMilliseconds: 1, scheduler: {
      now() { clocks++; return 0; },
      setTimeout(fn) { callbacks.push(fn); return fn; },
      clearTimeout() {},
    } }).execute({
      command: "sleep", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() { assert.fail("output"); } },
      stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
      checkBudget() { if (denied) throw reason; },
    }));
    assert.equal(callbacks.length, 1);
    denied = true;
    callbacks[0]!();
    // Complete any incorrectly rearmed timers so the regression cannot hang.
    for (let index = 1; index < callbacks.length; index++) callbacks[index]!();
    await assert.rejects(pending, error => Object.is(error, reason));
    assert.equal(clocks, 1);
    assert.equal(callbacks.length, 1);
    assert.equal(diagnostics, "");
  });
}
