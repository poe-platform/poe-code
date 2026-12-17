import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { sleepCommands } from "../../src/commands/sleep/index.js";

test("published sleep accepts shell numeric locales and preserves timer bounds", async () => {
  const fs = createMemoryFuseFileSystem();
  const steps: number[] = [];
  const shell = new Shell({ fs, env: { LANG: "C" } }).use(sleepCommands({
    maxTimerMilliseconds: 1000,
    scheduler: {
      now: () => 0,
      setTimeout(fn, ms) { steps.push(ms); queueMicrotask(fn); return fn; },
      clearTimeout() {},
    },
  }));
  try {
    for (const value of ["1,5", "1.5"]) {
      steps.length = 0;
      const result = await shell.exec(`LC_NUMERIC=de_DE.UTF-8 sleep ${value} > /result`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.deepEqual(steps, [1000, 500]);
      assert.deepEqual(await readFuseFile(fs, "/result"), new Uint8Array());
    }
    steps.length = 0;
    const result = await shell.exec("LC_ALL=C LC_NUMERIC=de_DE.UTF-8 sleep 1,5");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "sleep: invalid time interval '1,5'\nTry 'sleep --help' for more information.\n");
    assert.deepEqual(steps, []);
  } finally {
    await shell.dispose();
  }
});
