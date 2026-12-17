import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { sleepCommands } from "../../src/commands/sleep/index.js";

test("the pinned sleep plugin preserves fractional requests and decimal underflow", async () => {
  const steps: number[] = [];
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(sleepCommands({ scheduler: {
    now: () => 0,
    setTimeout(fn, milliseconds) { steps.push(milliseconds); queueMicrotask(fn); return fn; },
    clearTimeout() {},
  } }));
  try {
    assert.partialDeepStrictEqual(await shell.exec("sleep 1234e-3 567.89e-6; sleep 1e-1000000"), {
      exitCode: 0, stdout: "", stderr: "",
    });
    assert.deepEqual(steps, [1234.5678899999998]);
  } finally {
    await shell.dispose();
  }
});
