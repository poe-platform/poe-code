import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createBcCommand } from "../../src/commands/bc/index.js";
import { createCommandArguments, toByteSource } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled bc cancels while stdout is still pending", async () => {
  const controller = new AbortController();
  const reason = { cancelled: true };
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  let settled = false;
  const execution = Promise.resolve(createBcCommand().execute({
    command: "bc", args: createCommandArguments([]).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("1"), signal: controller.signal,
    stdout: { write() { start(); return pending; } },
    stderr: { async write() { assert.fail("cancellation must not emit a diagnostic"); } },
  }));
  const checked = assert.rejects(execution, error => {
    settled = true;
    return error === reason;
  });
  void checked.catch(() => {});
  try {
    await started;
    controller.abort(reason);
    await setImmediate();
    assert.equal(settled, true, "abort must settle execution before stdout completes");
    await checked;
  } finally {
    release();
    await checked.catch(() => {});
  }
});
