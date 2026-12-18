import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, FsError, type CommandContext } from "safe-bash-contracts";
import { createGetconfCommand } from "./index.js";

function invocation(args: string[]) {
  const output = { stdout: "", stderr: "" };
  const context: CommandContext = {
    command: "getconf", args: createCommandArguments(args).args, cwd: "/", env: {},
    signal: new AbortController().signal,
    get fs(): never { return assert.fail("configuration scans must not access the filesystem"); },
    get stdin(): never { return assert.fail("configuration scans must not read stdin"); },
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, output };
}

for (const args of [["-a"], ["ARG_MAX"], ["--help"], ["--version"], ["UNKNOWN"]]) {
  test(`getconf ${args[0]} preserves an owning budget denial before work`, async () => {
    for (const reason of [{ budget: "exhausted" }, new FsError("EFBIG"), undefined]) {
      const { context, output } = invocation(args);
      let reads = 0;
      const command = createGetconfCommand({ variables: { get AUDIT() { reads++; return "abc"; } } });
      await assert.rejects(async () => command.execute(Object.assign(context, { checkBudget() { throw reason; } })),
        error => Object.is(error, reason));
      assert.equal(reads, 0);
      assert.deepEqual(output, { stdout: "", stderr: "" });
    }
  });
}

test("getconf checks the owning budget between argument reads", async () => {
  const { context, output } = invocation([]);
  let reads = 0;
  const args = ["--", "ARG_MAX", "extra"];
  Object.defineProperty(args, 0, { get() { reads++; return "--"; } });
  Object.defineProperty(args, 1, { get() { reads++; return "ARG_MAX"; } });
  const reason = { budget: "arguments" };
  await assert.rejects(async () => createGetconfCommand().execute(Object.assign(context, { args,
    checkBudget() { if (reads > 0) throw reason; },
  })), error => error === reason);
  assert.equal(reads, 1);
  assert.deepEqual(output, { stdout: "", stderr: "" });
});

test("getconf checks the owning budget while counting argument bytes", async t => {
  const { context, output } = invocation(["ARG_MAX"]);
  const codePointAt = t.mock.method(String.prototype, "codePointAt");
  const reason = { budget: "argument bytes" };
  await assert.rejects(async () => createGetconfCommand({ limits: { maxArgumentBytes: 100 } }).execute(Object.assign(context, {
    checkBudget() {
      if (codePointAt.mock.calls.some(call => call.this === "ARG_MAX")) throw reason;
    },
  })), error => error === reason);
  assert.equal(codePointAt.mock.calls.filter(call => call.this === "ARG_MAX").length, 1);
  assert.deepEqual(output, { stdout: "", stderr: "" });
});

for (const cancellation of [false, true]) {
  test(`getconf stops reading overrides on ${cancellation ? "cancellation" : "owning budget exhaustion"}`, async () => {
    const { context, output } = invocation(["-a"]);
    const controller = new AbortController();
    const reason = { budget: "overrides" };
    const reads: string[] = [];
    const variables = {
      get FIRST() { reads.push("FIRST"); if (cancellation) controller.abort(reason); return "abc"; },
      get SECOND() { reads.push("SECOND"); return 42; },
    };
    await assert.rejects(async () => createGetconfCommand({ variables }).execute(Object.assign(context, {
      signal: controller.signal,
      ...(!cancellation ? { checkBudget() { if (reads.length > 0) throw reason; } } : {}),
    })), error => error === reason);
    assert.deepEqual(reads, ["FIRST"]);
    assert.deepEqual(output, { stdout: "", stderr: "" });
  });
}

test("getconf checks the owning budget while formatting a listing row", async t => {
  const { context, output } = invocation(["-a"]);
  const codePointAt = t.mock.method(String.prototype, "codePointAt");
  const reason = { budget: "formatting" };
  await assert.rejects(async () => createGetconfCommand({ variables: { AUDIT: "abc" } }).execute(Object.assign(context, {
    checkBudget() { if (codePointAt.mock.calls.some(call => call.this === "PATH")) throw reason; },
  })), error => error === reason);
  assert.equal(codePointAt.mock.calls.filter(call => call.this === "PATH").length, 1);
  assert.deepEqual(output, { stdout: "", stderr: "" });
});

test("getconf keeps configured output with an omitted or accepting budget callback", async () => {
  for (const budget of [{}, { checkBudget() {} }]) {
    const { context, output } = invocation(["AUDIT"]);
    assert.deepEqual(await createGetconfCommand({ variables: { AUDIT: "abc" } }).execute(Object.assign(context, budget)),
      { exitCode: 0 });
    assert.deepEqual(output, { stdout: "abc\n", stderr: "" });
  }
});


test("getconf stops listing after the owner budget expires during a write", async () => {
  const { context, output } = invocation(["-a"]);
  const reason = { budget: "output" };
  await assert.rejects(async () => createGetconfCommand().execute(Object.assign(context, {
    checkBudget() { if (output.stdout) throw reason; },
  })), error => error === reason);
  assert.equal(output.stdout, "PATH                               /usr/local/bin:/usr/bin:/bin\n");
  assert.equal(output.stderr, "");
});
