import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "../../src/contracts/index.js";
import { createGetconfCommand } from "../../src/commands/getconf/index.js";

test("bundled getconf cancels a pending output write with the caller's reason", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel bundled getconf");
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  let cancellation: unknown;
  let succeeded = false;
  const execution = Promise.resolve(createGetconfCommand().execute({
    command: "getconf", args: createCommandArguments(["ARG_MAX"]).args,
    cwd: "/", env: {}, fs, signal: controller.signal, stdin: toByteSource(""),
    stdout: { write() { start(); return pending; } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  })).then(() => { succeeded = true; }, error => { cancellation = error; });
  try {
    await started;
    controller.abort(reason);
    await setImmediate();
    assert.equal(cancellation, reason);
    assert.equal(succeeded, false);
    release();
    await execution;
    assert.equal(succeeded, false);
  } finally {
    release();
    await execution;
    await fs.destroy();
  }
});
