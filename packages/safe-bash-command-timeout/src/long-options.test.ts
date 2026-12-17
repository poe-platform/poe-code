import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createTimeoutCommand, evalSyncTimeout } from "./index.js";

function context(args: string[]) {
  let stdout = "";
  let stderr = "";
  return {
    command: "timeout", args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
    output: () => ({ stdout, stderr }),
  } satisfies CommandContext & { output(): { stdout: string; stderr: string } };
}

// GNU timeout accepts unique prefixes; --ver remains ambiguous between verbose and version.
for (const flags of [
  ["--preserve"], ["--p"], ["--preserve-status"],
  ["--sig=0"], ["--s", "0"], ["--signal=0"],
  ["--verb"], ["--verbose"],
  ["--k=0"], ["--kill", "0"], ["--kill-after=0"],
]) {
  test(`unique long options invoke the child: ${flags.join(" ")}`, async () => {
    const ctx = context([...flags, "1", "echo", "--preserve"]);
    let calls = 0;
    const result = await createTimeoutCommand({
      async invoke(name, args, options) {
        calls++;
        assert.equal(name, "echo");
        assert.deepEqual(args, ["--preserve"]);
        await options!.stdout!.write(new TextEncoder().encode("child output\n"));
        return { exitCode: 7 };
      },
    }).execute(ctx);
    assert.equal(calls, 1);
    assert.equal(result.exitCode, 7);
    assert.deepEqual(ctx.output(), { stdout: "child output\n", stderr: "" });
    assert.equal(evalSyncTimeout([...flags, "1", "echo", "ready"]), flags[0]!.startsWith("--s") ? undefined : "ready\n");
  });
}

for (const flag of ["--ver", "--v", "--unknown", "--siggg=TERM", "--preserve=yes", "--f=1", "--verb=1", "--he=1", "--vers=1"]) {
  test(`invalid long option does not invoke a child: ${flag}`, async () => {
    const ctx = context([flag, "1", "echo", "ready"]);
    const result = await createTimeoutCommand({ invoke: async () => assert.fail("unexpected child") }).execute(ctx);
    assert.equal(result.exitCode, 125);
    assert.equal(ctx.output().stdout, "");
    assert.ok(ctx.output().stderr.startsWith("timeout: "));
    assert.ok(ctx.output().stderr.endsWith("Try 'timeout --help' for more information.\n"));
    assert.equal(evalSyncTimeout(ctx.args), undefined);
  });
}

for (const [prefix, full] of [["--h", "--help"], ["--vers", "--version"]]) {
  test(`${prefix} selects ${full}`, async () => {
    const ctx = context([prefix!]);
    assert.equal((await createTimeoutCommand().execute(ctx)).exitCode, 0);
    assert.deepEqual(ctx.output(), { stdout: evalSyncTimeout([full!]), stderr: "" });
    assert.equal(evalSyncTimeout(ctx.args), evalSyncTimeout([full!]));
  });
}

test("abbreviated options pass the selected policy and preserve child arguments", async () => {
  const ctx = context(["--preserve", "--sig=KILL", "--kill", "2", "--fore", "--verb", "1", "child", "--sig=TERM"]);
  let called = false;
  const result = await createTimeoutCommand({
    async killAfterPolicy(_context, name, args, _options, policy) {
      called = true;
      assert.equal(name, "child");
      assert.deepEqual(args, ["--sig=TERM"]);
      assert.deepEqual(policy, {
        durationMilliseconds: 1000, killAfterMilliseconds: 2000,
        signalNumber: 9, preserveStatus: true, foreground: true, verbose: true,
      });
      return { exitCode: 137 };
    },
  }).execute(ctx);
  assert.ok(called);
  assert.equal(result.exitCode, 137);
  assert.deepEqual(ctx.output(), { stdout: "", stderr: "" });
});

for (const [flags, expected] of [
  [["--preserve"], 143],
  [["--preserve-status"], 143],
  [[], 124],
] as const) {
  test(`deadline status respects ${flags.join(" ")}`, async () => {
    const ctx = context([...flags, "1", "child"]);
    let callback: () => void = () => assert.fail("timer was not armed");
    let now = 0;
    let cleared = false;
    const result = await createTimeoutCommand({
      scheduler: {
        now: () => now,
        setTimeout(fn) { callback = fn; return 1; },
        clearTimeout() { cleared = true; },
      },
      async invoke(_name, _args, options) {
        now = 1000;
        callback();
        throw options!.signal!.reason;
      },
    }).execute(ctx);
    assert.equal(result.exitCode, expected);
    assert.ok(cleared);
    assert.deepEqual(ctx.output(), { stdout: "", stderr: "" });
  });
}

for (const flags of [["--sig=TERM"], ["--s", "TERM"], ["--signal=TERM"], ["--fore"], ["--foreground"]]) {
  test(`signal options respect the host policy: ${flags.join(" ")}`, async () => {
    let called = false;
    const withPolicy = await createTimeoutCommand({
      async killAfterPolicy(_context, name, args, _options, policy) {
        called = true;
        assert.equal(name, "child");
        assert.deepEqual(args, []);
        assert.equal(policy.signalNumber, 15);
        assert.equal(policy.foreground, flags[0]!.startsWith("--fore") ? true : undefined);
        return { exitCode: 7 };
      },
    }).execute(context([...flags, "1", "child"]));
    assert.ok(called);
    assert.equal(withPolicy.exitCode, 7);
  });
}
