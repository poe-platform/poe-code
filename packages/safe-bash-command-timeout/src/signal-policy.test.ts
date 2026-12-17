import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createTimeoutCommand, evalSyncTimeout, type KillAfterPolicy } from "./index.js";

function invocation(args: readonly string[]) {
  let stdout = "";
  let stderr = "";
  let launches = 0;
  const context: CommandContext = {
    command: "timeout", args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
    async invoke() { launches++; return { exitCode: 7 }; },
  };
  return { context, output: () => ({ stdout, stderr, launches }) };
}

// Portable invocation has cancellation, but no virtual signal/disposition or
// process-group control contract. Require the host policy before child effects.
for (const flags of [
  ["--signal=TERM"], ["--signal", "USR1"], ["-sKILL"], ["-ps", "CHLD"],
  ["--signal=STOP"], ["--signal=CONT"], ["--foreground"], ["-vf"],
]) {
  test(`portable ${flags.join(" ")} requires a signal policy before launch`, async () => {
    const { context, output } = invocation([...flags, "1", "child"]);
    let timers = 0;
    const result = await createTimeoutCommand({ scheduler: {
      now: () => 0,
      setTimeout() { timers++; return 1; },
      clearTimeout() {},
    } }).execute(context);
    assert.equal(result.exitCode, 125);
    assert.deepEqual(output(), {
      stdout: "", stderr: "timeout: signal delivery and foreground control are unavailable on this host\n", launches: 0,
    });
    assert.equal(timers, 0);
    assert.equal(evalSyncTimeout([...flags, "1", "echo", "must-not-run"]), undefined);
  });
}

test("disabled deadlines do not require a signal policy", async () => {
  for (const duration of ["0", "inf"]) {
    const { context, output } = invocation(["--signal=STOP", "--foreground", duration, "child"]);
    assert.equal((await createTimeoutCommand().execute(context)).exitCode, 7);
    assert.deepEqual(output(), { stdout: "", stderr: "", launches: 1 });
  }
});

test("signal zero expires without cancelling and preserves the child status on request", async () => {
  for (const preserve of [false, true]) {
    const { context, output } = invocation(["--signal=0", ...(preserve ? ["-p"] : []), "1", "child"]);
    let expire!: () => void;
    let cleared = 0;
    const result = await createTimeoutCommand({ scheduler: {
      now: () => 0,
      setTimeout(callback) { expire = callback; return 1; },
      clearTimeout() { cleared++; },
    } }).execute({ ...context, async invoke(_name, _args, options) {
      expire();
      assert.equal(options!.signal!.aborted, false);
      await options!.stdout!.write(new TextEncoder().encode("completed\n"));
      return { exitCode: 7 };
    } });
    assert.equal(result.exitCode, preserve ? 7 : 124);
    assert.equal(output().stdout, "completed\n");
    assert.equal(output().stderr, "");
    assert.equal(cleared, 1);
  }
});

test("explicit signals and foreground control reach the trusted policy unchanged", async () => {
  for (const binding of ["option", "capability"] as const) {
    const { context, output } = invocation(["-fpsUSR1", "1", "child", "arg"]);
    const policy: KillAfterPolicy = async (childContext, command, args, options, selected) => {
      assert.equal(childContext, context);
      assert.equal(command, "child");
      assert.deepEqual(args, ["arg"]);
      assert.equal(options.signal, context.signal);
      assert.deepEqual(selected, {
        durationMilliseconds: 1000, killAfterMilliseconds: Infinity,
        signalNumber: 10, preserveStatus: true, foreground: true,
      });
      await options.stdout!.write(new TextEncoder().encode("handled USR1\n"));
      return { exitCode: 23 };
    };
    if (binding === "capability") Object.assign(context, { capabilities: { timeoutKillAfterPolicy: policy } });
    const result = await createTimeoutCommand(binding === "option" ? { killAfterPolicy: policy } : undefined).execute(context);
    assert.equal(result.exitCode, 23);
    assert.deepEqual(output(), { stdout: "handled USR1\n", stderr: "", launches: 0 });
  }
});
