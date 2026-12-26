import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, type CommandContext } from "safe-bash-contracts";
import { createNprocCommand } from "./index.js";

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    command: "nproc", args: [], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal,
    ...overrides,
  };
}

// Recorded invocation-budget regression: [], --help and --unknown ignored a
// supplied refusal and wrote output. The owning callback's exact value must win.
for (const args of [[], ["--help"], ["--unknown"], ["--version"]]) {
  test(`nproc observes an exhausted execution budget before work: ${JSON.stringify(args)}`, async () => {
    const refusal = Symbol("execution budget exhausted");
    const events: string[] = [];
    const invocation = {
      ...context(),
      get args() { events.push("args"); return args; },
      get env() { events.push("env"); return {}; },
      checkBudget() { events.push("budget"); throw refusal; },
      stdout: { async write() { events.push("stdout"); } },
      stderr: { async write() { events.push("stderr"); } },
      memoryBudget: { reserve() { events.push("memory"); return () => {}; } },
    };
    await assert.rejects(Promise.resolve(createNprocCommand({ limits: { maxArgumentBytes: 1 } }).execute(invocation)),
      error => error === refusal);
    assert.deepEqual(events, ["budget"]);
  });
}

test("nproc preserves preabort precedence over the supplied execution budget", async () => {
  const reason = Symbol("already aborted");
  for (const args of [[], ["--help"], ["--unknown"]]) {
    let calls = 0;
    let writes = 0;
    const sink = { async write() { writes++; } };
    await assert.rejects(Promise.resolve(createNprocCommand().execute(context({
      args, signal: AbortSignal.abort(reason), stdout: sink, stderr: sink,
      checkBudget() { calls++; throw new Error("budget refused"); },
    }))), error => error === reason);
    assert.equal(calls, 0);
    assert.equal(writes, 0);
  }
});

test("nproc preserves default output with an admitted or omitted execution budget", async () => {
  for (const supplied of [false, true]) {
    const events: string[] = [];
    let stdout = "";
    let stderr = "";
    const result = await createNprocCommand().execute(context({
      ...(supplied ? { checkBudget() { events.push("budget"); } } : {}),
      stdout: { async write(chunk) { events.push("stdout"); stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    }));
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "4\n", stderr: "" });
    assert.deepEqual(events, supplied ? ["budget", "stdout"] : ["stdout"]);
  }
});
