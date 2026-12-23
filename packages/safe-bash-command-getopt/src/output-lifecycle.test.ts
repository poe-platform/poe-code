import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type ByteSink } from "safe-bash-contracts";
import { createGetoptCommand } from "./index.js";
import { Budget } from "./internal.js";

for (const mode of ["preclosed stderr", "stderr closes during write", "preclosed stdout", "stderr rejects", "stdout rejects"] as const) {
  test(`getopt stops and drains output when ${mode}`, async t => {
    const caller = new AbortController();
    const stdoutClosed = new AbortController();
    const stderrClosed = new AbortController();
    const reason = new Error(mode);
    const values = createCommandArguments(["-o", "", "--", "--bad", "--worse"]);
    const stdout: string[] = [], stderr: string[] = [];
    let diagnosticRetained = 0;
    const retain = Budget.prototype.retain;
    t.mock.method(Budget.prototype, "retain", function (this: Budget, amount: number, diagnostic = false) {
      const release = retain.call(this, amount, diagnostic);
      if (diagnostic) diagnosticRetained += amount;
      return () => {
        if (diagnostic) diagnosticRetained -= amount;
        release();
      };
    });
    let startWrite!: () => void;
    let finishWrite!: () => void;
    const writeStarted = new Promise<void>(resolve => { startWrite = resolve; });
    const writing = new Promise<void>(resolve => { finishWrite = resolve; });
    let writeFinished = false;
    const sinks: Record<"stdout" | "stderr", ByteSink> = {
      stdout: {
        async write() { assert.fail("owned stdout must be used"); },
        ownedOutput: {
          consumerClosed: stdoutClosed.signal,
          async write(bytes) {
            stdout.push(new TextDecoder().decode(bytes));
            if (mode === "stdout rejects") throw reason;
          },
        },
      },
      stderr: {
        async write() { assert.fail("owned stderr must be used"); },
        ownedOutput: {
          consumerClosed: stderrClosed.signal,
          async write(bytes) {
            stderr.push(new TextDecoder().decode(bytes));
            if (mode === "stderr rejects") throw reason;
            if (mode === "stderr closes during write") {
              stderrClosed.abort(reason);
              startWrite();
              await writing;
              writeFinished = true;
            }
          },
        },
      },
    };
    if (mode === "stderr rejects") sinks.stderr = { write: sinks.stderr.ownedOutput!.write };
    if (mode === "stdout rejects") sinks.stdout = { write: sinks.stdout.ownedOutput!.write };
    if (mode === "preclosed stderr") stderrClosed.abort(reason);
    if (mode === "preclosed stdout") stdoutClosed.abort(reason);
    let settled = false;
    const execution = createGetoptCommand().execute({
      command: "getopt", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), ...sinks, signal: caller.signal,
    });
    const rejected = assert.rejects(async () => execution, error => error === reason).finally(() => { settled = true; });
    if (mode === "stderr closes during write") {
      await writeStarted;
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(settled, false, "wait for the admitted write to finish");
      assert.ok(diagnosticRetained > 0, "retain the admitted diagnostic buffer");
      finishWrite();
    }
    await rejected;
    assert.equal(stdout.length, mode === "stdout rejects" ? 1 : 0);
    assert.equal(stderr.length, mode.startsWith("preclosed") ? 0 : mode === "stdout rejects" ? 2 : 1);
    assert.equal(writeFinished, mode === "stderr closes during write");
    assert.equal(diagnosticRetained, 0, "release diagnostic reservations");
    for (const signal of [caller.signal, stdoutClosed.signal, stderrClosed.signal]) {
      assert.deepEqual(getEventListeners(signal, "abort"), [], "release output listeners");
    }
  });
}
