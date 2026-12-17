import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { timeoutCommands } from "../src/commands/timeout/index.js";

test("bundled timeout preserves locale fractions and disables underflowed deadlines", async () => {
  const fs = createMemoryFuseFileSystem();
  const delays: number[] = [];
  let expire: (() => void) | undefined;
  let launches = 0;
  const shell = new Shell({ fs }).use(timeoutCommands({ scheduler: {
    now: () => 0,
    setTimeout(callback, milliseconds) { expire = callback; delays.push(milliseconds); return callback; },
    clearTimeout() { expire = undefined; },
  } }));
  shell.commands.register({ name: "child", async execute(context) {
    launches++;
    expire?.();
    context.signal.throwIfAborted();
    await context.stdout.write(new TextEncoder().encode("done"));
    return { exitCode: 7 };
  } });
  try {
    assert.partialDeepStrictEqual(await shell.exec("LC_NUMERIC=de_DE.UTF-8 timeout 0,0005 child"), {
      exitCode: 124, stdout: "", stderr: "",
    });
    assert.deepEqual(delays, [0.5]);
    assert.partialDeepStrictEqual(await shell.exec("timeout 1e-999 child"), {
      exitCode: 7, stdout: "done", stderr: "",
    });
    assert.deepEqual(delays, [0.5]);
    assert.equal(launches, 2);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
