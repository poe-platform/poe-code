import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type ByteSink, type CommandContext } from "safe-bash-contracts";
import { createCalCommand } from "./index.js";

function fixture(command: string, args: readonly string[], sink: ByteSink) {
  const controller = new AbortController();
  let live = 0;
  let reservations = 0;
  const context: CommandContext = {
    command, args: createCommandArguments(args).args, cwd: "/",
    env: { LC_ALL: "C", TZ: "UTC" },
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: sink, stderr: sink, signal: controller.signal,
    memoryBudget: { reserve(bytes) {
      live += bytes;
      reservations++;
      let released = false;
      return () => {
        assert.equal(released, false);
        released = true;
        live -= bytes;
      };
    } },
  };
  return { context, controller, get live() { return live; }, get reservations() { return reservations; } };
}

const outputs = [
  ["cal", ["2", "2024"]],
  ["ncal", ["2", "2024"]],
  ["cal", ["2024"]],
  ["ncal", ["2024"]],
  ["cal", ["--help"]],
  ["cal", ["--invalid"]],
] as const;

for (const [command, args] of outputs) {
  test(`${command} ${args.join(" ")} cancels a pending write and releases reservations`, async () => {
    let resume!: () => void;
    let started!: () => void;
    const pending = new Promise<void>(resolve => { resume = resolve; });
    const writing = new Promise<void>(resolve => { started = resolve; });
    let writes = 0;
    const run = fixture(command, args, { write() {
      writes++;
      started();
      return pending;
    } });
    const reason = new Error("cancel pending calendar output");
    const execution = Promise.resolve(createCalCommand().execute(run.context));
    const rejected = assert.rejects(execution, error => error === reason);
    try {
      await writing;
      const reservations = run.reservations;
      if (!args[0].startsWith("--")) assert.ok(run.live > 0);
      run.controller.abort(reason);
      // An event-loop turn exposes a stuck await without an elapsed-time threshold.
      assert.equal(await Promise.race([rejected.then(() => "rejected"), setImmediate("pending")]), "rejected");
      assert.equal(run.live, 0);
      assert.equal(run.reservations, reservations);
      assert.equal(writes, 1);
    } finally {
      resume();
      await rejected;
    }
    assert.equal(writes, 1, "settling the old write cannot restart output");
  });

  test(`${command} ${args.join(" ")} preserves sink failure identity`, async () => {
    const reason = new Error("sink failed");
    const run = fixture(command, args, { async write() { throw reason; } });
    await assert.rejects(async () => createCalCommand().execute(run.context), error => error === reason);
    assert.equal(run.live, 0);
  });
}

for (const reason of [null, false, 0, ""]) {
  test(`help preserves falsey cancellation reason ${JSON.stringify(reason)} inside write`, async () => {
    let resume!: () => void;
    const pending = new Promise<void>(resolve => { resume = resolve; });
    const run = fixture("cal", ["--help"], { write() {
      run.controller.abort(reason);
      return pending;
    } });
    const rejected = assert.rejects(async () => createCalCommand().execute(run.context), error => error === reason);
    try {
      assert.equal(await Promise.race([rejected.then(() => "rejected"), setImmediate("pending")]), "rejected");
    } finally {
      resume();
      await rejected;
    }
  });
}
