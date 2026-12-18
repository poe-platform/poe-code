import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createEnvCommand } from "./index.js";

function invocation(args: string[]) {
  const streams = { stdout: "", stderr: "" };
  const argumentValues = createCommandArguments(args);
  const controller = new AbortController();
  const context: CommandContext = {
    command: "env", args: argumentValues.args, argumentValues, cwd: "/", env: { KEEP: "parent" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write(bytes) { streams.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { streams.stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, streams, controller };
}

// GNU coreutils env 9.7: setup failures use 125, including split-string usage.
for (const [args, diagnostic] of [
  [["--bad"], "unrecognized option '--bad'"],
  [["--bad", "-S", "probe"], "unrecognized option '--bad'"],
  [["--split-string probe"], "unrecognized option '--split-string probe'"],
  [["-S", "--bad probe"], "unrecognized option '--bad'"],
  [["-S", "-0 probe"], "cannot specify --null with a command"],
  [["-a"], "option requires an argument -- 'a'"],
  [["--argv0"], "option '--argv0' requires an argument"],
  [["-u", "A=B", "probe"], "cannot unset 'A=B': Invalid argument"],
  [["-u", "", "probe"], "cannot unset '': Invalid argument"],
  [["-i", "-u"], "option requires an argument -- 'u'"],
  [["--ignore-environment", "--unset"], "option '--unset' requires an argument"],
  [["-C", "/missing", "probe"], "ENOENT"],
  [["-S", "-C /missing probe"], "ENOENT"],
  [["-S", "probe '"], "no terminating quote in -S string"],
] as const) {
  test(`env setup failure is 125 for ${JSON.stringify(args)}`, async () => {
    const { context, streams } = invocation([...args]);
    let calls = 0;
    const result = await createEnvCommand({ execute() { calls++; return { exitCode: 0 }; } }).execute(context);
    assert.equal(result.exitCode, 125);
    assert.equal(streams.stdout, "");
    assert.ok(streams.stderr.startsWith("env: "), streams.stderr);
    assert.ok(streams.stderr.includes(diagnostic), streams.stderr);
    assert.equal(calls, 0);
    assert.deepEqual(context.env, { KEEP: "parent" });
    assert.equal(context.cwd, "/");
  });
}

for (const capability of ["execute", "invoke"] as const) {
  test(`env maps ${capability} filesystem failures and preserves child statuses`, async () => {
    for (const [code, status] of [["ENOENT", 127], ["EACCES", 126], ["ENOTDIR", 126], ["ENOTSUP", 126], ["EPIPE", 141]] as const) {
      const { context, streams } = invocation(["probe"]);
      const error = new FsError(code, { path: "probe" });
      const fail = async () => { throw error; };
      const command = createEnvCommand(capability === "execute" ? { execute: fail } : {});
      assert.equal((await command.execute({ ...context, ...(capability === "invoke" ? { invoke: fail } : {}) })).exitCode, status, code);
      assert.equal(streams.stdout, "");
      assert.equal(streams.stderr, code === "EPIPE" ? "" : `env: ${error.message}\n`);
    }
    const { context, streams } = invocation(["-S", "-i VALUE=child probe literal"]);
    let calls = 0;
    const child = () => { calls++; return { exitCode: 23 }; };
    const command = createEnvCommand(capability === "execute" ? { execute: child } : {});
    assert.equal((await command.execute({ ...context, ...(capability === "invoke" ? { invoke: async () => child() } : {}) })).exitCode, 23);
    assert.deepEqual(streams, { stdout: "", stderr: "" });
    assert.equal(calls, 1);
  });

  test(`env preserves cancellation from ${capability}`, async () => {
    const { context, streams, controller } = invocation(["probe"]);
    const reason = new FsError("ENOENT", { message: "caller cancellation" });
    const cancel = async () => { controller.abort(reason); throw reason; };
    const command = createEnvCommand(capability === "execute" ? { execute: cancel } : {});
    await assert.rejects(Promise.resolve(command.execute({ ...context, ...(capability === "invoke" ? { invoke: cancel } : {}) })), error => error === reason);
    assert.deepEqual(streams, { stdout: "", stderr: "" });
  });
}

test("env keeps split-string limits and internal diagnostics bounded", async () => {
  const limited = invocation(["-S", "probe literal"]);
  assert.equal((await createEnvCommand({ envSplitLimits: { bytes: 1 } }).execute(limited.context)).exitCode, 125);
  assert.equal(limited.streams.stdout, "");
  assert.ok(limited.streams.stderr.includes("split-string byte limit exceeded"));
  const internal = invocation(["probe"]);
  const error = new Error("private callback detail");
  const observed: unknown[] = [];
  assert.equal((await createEnvCommand({ execute() { throw error; } }).execute({
    ...internal.context, onInternalError(failure) { observed.push(failure); },
  })).exitCode, 1);
  assert.deepEqual(internal.streams, { stdout: "", stderr: "env: internal error\n" });
  assert.deepEqual(observed, [error]);
});
