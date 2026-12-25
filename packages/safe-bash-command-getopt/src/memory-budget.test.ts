import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSink, type CommandContext } from "safe-bash-contracts";
import { createGetoptCommand } from "./index.js";

const fs = createMemoryFuseFileSystem();
after(() => fs.destroy());
const value = "x".repeat(512);
const context: CommandContext = {
  command: "getopt", args: ["-o", "a:", "--", "-a", value], cwd: "/", env: {}, fs,
  stdin: toByteSource(""), signal: new AbortController().signal,
  stdout: { async write() { assert.fail("unexpected stdout"); } },
  stderr: { async write() { assert.fail("unexpected stderr"); } },
};

for (const admission of [1, 2, 3]) {
  test(`shared memory denial at reservation ${admission} publishes no output`, async () => {
    const reason = new Error("shared memory denied");
    let reservations = 0;
    let releases = 0;
    await assert.rejects(async () => createGetoptCommand().execute({
      ...context,
      memoryBudget: { reserve() {
        if (++reservations === admission) throw reason;
        return () => { releases++; };
      } },
    }), error => error === reason);
    assert.equal(reservations, admission);
    assert.equal(releases, admission - 1);
  });
}

for (const mode of ["success", "sink failure", "cancellation", "invalid argument", "diagnostic", "cleanup failure"] as const) {
  test(`shared memory is balanced after ${mode}`, async () => {
    const caller = new AbortController();
    const reason = new Error(mode);
    const reservations = new Set<number>();
    let next = 0;
    let retained = 0;
    let output = "";
    let diagnostics = "";
    const stdout: ByteSink = { async write(bytes) {
      assert.ok(reservations.size >= 2, "arguments and output remain reserved during writes");
      assert.ok(retained >= bytes.length);
      output += new TextDecoder().decode(bytes);
      if (mode === "sink failure") throw reason;
      if (mode === "cancellation") {
        caller.abort(reason);
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.ok(reservations.size >= 2, "cancellation drains the admitted write before release");
      }
    } };
    const execution = createGetoptCommand().execute({
      ...context, signal: caller.signal,
      args: mode === "invalid argument" ? ["-o", "", "--", "\0"]
        : mode === "diagnostic" || mode === "cleanup failure"
          ? ["-l", "alpha,beta", "-o", "", "--", "operand", "--unknown"] : context.args,
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes > 0);
        const id = next++;
        reservations.add(id);
        retained += bytes;
        return () => {
          assert.ok(reservations.delete(id), "each reservation retires exactly once");
          retained -= bytes;
          if (mode === "cleanup failure" && id === 0) throw reason;
        };
      } },
      stdout: mode === "cancellation" ? {
        async write() { assert.fail("use owned output"); },
        ownedOutput: { consumerClosed: new AbortController().signal, write: stdout.write },
      } : stdout,
      stderr: { async write(bytes) {
        assert.ok(reservations.size >= 2, "diagnostic output also reserves shared memory");
        diagnostics += new TextDecoder().decode(bytes);
      } },
    });
    if (mode === "sink failure" || mode === "cancellation" || mode === "cleanup failure") {
      await assert.rejects(async () => execution, error => error === reason);
    } else {
      const result = await execution;
      assert.equal(result.exitCode, mode === "success" ? 0 : mode === "invalid argument" ? 2 : 1);
      if (mode === "success") assert.equal(output, ` -a '${value}' --\n`);
      else assert.ok(diagnostics.length > 0);
    }
    assert.ok(next >= 2);
    assert.equal(retained, 0);
    assert.equal(reservations.size, 0);
  });
}
