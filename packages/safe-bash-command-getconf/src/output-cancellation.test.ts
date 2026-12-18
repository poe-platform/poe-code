import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type ByteSink, type CommandContext } from "safe-bash-contracts";
import { createGetconfCommand } from "./index.js";

function context(args: string[], signal: AbortSignal, sink: ByteSink): CommandContext {
  return {
    command: "getconf", args: createCommandArguments(args).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal, stdin: toByteSource(""), stdout: sink, stderr: sink,
  };
}

for (const args of [["ARG_MAX"], ["-a"], ["--help"], ["--version"], ["UNKNOWN"]]) {
  for (const lateFailure of [false, true]) {
    test(`getconf ${args[0]} cancels pending output before late ${lateFailure ? "rejection" : "completion"}`, async () => {
      const controller = new AbortController();
      const reason = new Error("cancel this getconf output");
      let start!: () => void;
      let release!: () => void;
      let fail!: (reason: unknown) => void;
      const started = new Promise<void>(resolve => { start = resolve; });
      const pending = new Promise<void>((resolve, reject) => { release = resolve; fail = reject; });
      let writes = 0;
      const invocation = context(args, controller.signal, {
        write() { writes++; start(); return pending; },
      });
      const completed: unknown[] = [];
      const rejected: unknown[] = [];
      const execution = Promise.resolve(createGetconfCommand().execute(invocation))
        .then(value => { completed.push(value); }, error => { rejected.push(error); });
      try {
        await started;
        await setImmediate();
        assert.deepEqual(completed, []);
        assert.deepEqual(rejected, []);
        controller.abort(reason);
        await setImmediate();
        assert.deepEqual(rejected, [reason]);
        assert.equal(rejected[0], reason);
        assert.deepEqual(completed, []);
        assert.equal(getEventListeners(controller.signal, "abort").length, 0);
        if (lateFailure) fail(new Error("late sink failure"));
        else release();
        await execution;
        // Node's test runner also reports any unhandled late sink rejection.
        await setImmediate();
        assert.deepEqual(rejected, [reason]);
        assert.deepEqual(completed, []);
        assert.equal(writes, 1);
      } finally {
        release();
        await execution;
        await invocation.fs.destroy();
      }
    });
  }
}

for (const args of [["ARG_MAX"], ["-a"]]) {
  test(`getconf ${args[0]} waits for writable output and releases abort listeners`, async () => {
    const controller = new AbortController();
    let start!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const pending = new Promise<void>(resolve => { release = resolve; });
    let output = "";
    const invocation = context(args, controller.signal, {
      write(bytes) { output += new TextDecoder().decode(bytes); start(); return pending; },
    });
    let completed = false;
    const execution = Promise.resolve(createGetconfCommand().execute(invocation))
      .then(result => { completed = true; return result; });
    try {
      await started;
      await setImmediate();
      assert.equal(completed, false);
      release();
      assert.deepEqual(await execution, { exitCode: 0 });
      assert.equal(getEventListeners(controller.signal, "abort").length, 0);
      if (args[0] === "ARG_MAX") assert.equal(output, "2097152\n");
      else assert.ok(output.includes("ARG_MAX                            2097152\n"));
    } finally {
      release();
      await execution;
      await invocation.fs.destroy();
    }
  });

  test(`getconf ${args[0]} preserves pre-abort without writing`, async () => {
    const controller = new AbortController();
    const reason = new Error("cancel before getconf");
    controller.abort(reason);
    const invocation = context(args, controller.signal, {
      async write() { assert.fail("pre-aborted command must not write"); },
    });
    try {
      await assert.rejects(async () => createGetconfCommand().execute(invocation), error => error === reason);
      assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    } finally { await invocation.fs.destroy(); }
  });
}
