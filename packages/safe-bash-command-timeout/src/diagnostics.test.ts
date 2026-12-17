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

test("help documents options, duration units, statuses and portable boundaries in both paths", async () => {
  const ctx = context(["--help"]);
  assert.equal((await createTimeoutCommand().execute(ctx)).exitCode, 0);
  const { stdout, stderr } = ctx.output();
  assert.equal(stderr, "");
  assert.equal(evalSyncTimeout(["--help"]), stdout);
  for (const text of [
    "--preserve-status", "--foreground", "--kill-after", "--signal", "--verbose", "--help", "--version",
    "seconds", "minutes", "hours", "days", "0", "infinite", "AbortSignal", "trusted host", "signal 0",
    "124", "125", "126", "127", "137", "143", "exit status of COMMAND",
  ]) assert.ok(stdout.includes(text), `help is missing ${text}`);
});

// Recorded GNU timeout diagnostics; missing operands retain the portable profile's
// more specific explanation, followed by the same help guidance.
for (const [args, message] of [
  [[], "timeout: missing operand"],
  [["1"], "timeout: missing operand after ‘1’"],
  [["wat", "child"], "timeout: invalid time interval ‘wat’"],
  [["--kill-after=bad", "1", "child"], "timeout: invalid time interval ‘bad’"],
  [["-kbad", "1", "child"], "timeout: invalid time interval ‘bad’"],
  [["--signal=bad", "1", "child"], "timeout: ‘bad’: invalid signal"],
  [["-sbad", "1", "child"], "timeout: ‘bad’: invalid signal"],
  [["--signal"], "timeout: option '--signal' requires an argument"],
  [["--kill-after"], "timeout: option '--kill-after' requires an argument"],
  [["-s"], "timeout: option requires an argument -- 's'"],
  [["-vk"], "timeout: option requires an argument -- 'k'"],
  [["-z"], "timeout: invalid option -- 'z'"],
  [["--bad"], "timeout: unrecognized option '--bad'"],
  [["--ver"], "timeout: option '--ver' is ambiguous; possibilities: '--verbose' '--version'"],
  [["--verb=1"], "timeout: option '--verbose' doesn't allow an argument"],
] satisfies [string[], string][]) {
  test(`argument diagnostics identify the offending operand: ${args.join(" ")}`, async () => {
    const ctx = context(args);
    const result = await createTimeoutCommand({ invoke: async () => assert.fail("invalid arguments launched a child") }).execute(ctx);
    assert.equal(result.exitCode, 125);
    assert.deepEqual(ctx.output(), { stdout: "", stderr: `${message}\nTry 'timeout --help' for more information.\n` });
  });
}

for (const zeroSignal of [false, true]) {
  test(`verbose reports ${zeroSignal ? "signal 0" : "TERM cancellation"} before the child settles`, async () => {
    const ctx = context(["-v", ...(zeroSignal ? ["-s0"] : []), "1", "child"]);
    let expire!: () => void;
    let finish!: (value: { exitCode: number }) => void;
    let childSignal!: AbortSignal;
    let cleared = 0;
    const child = new Promise<{ exitCode: number }>(resolve => { finish = resolve; });
    let settled = false;
    const running = Promise.resolve(createTimeoutCommand({
      scheduler: {
        now: () => 0,
        setTimeout(callback) { expire = callback; return 1; },
        clearTimeout() { cleared++; },
      },
      invoke(_name, _args, options) { childSignal = options!.signal!; return child; },
    }).execute(ctx)).then(result => { settled = true; return result; });
    try {
      expire();
      await Promise.resolve();
      assert.equal(childSignal.aborted, !zeroSignal);
      assert.equal(settled, false);
      assert.deepEqual(ctx.output(), {
        stdout: "",
        stderr: `timeout: cooperative deadline expired (signal ${zeroSignal ? "0" : "TERM"}) for command ‘child’\n`,
      });
    } finally {
      finish({ exitCode: 7 });
      assert.equal((await running).exitCode, 124);
      assert.equal(cleared, 1);
    }
  });
}

test("verbose output failures are observed and propagated after child cleanup", async () => {
  for (const limited of [false, true]) {
    const ctx = context(["-v", "1", "child"]);
    const failure = new Error("stderr failed");
    let expire!: () => void;
    let cleared = false;
    const running = createTimeoutCommand({
      ...(limited ? { limits: { maxOutputBytes: 1 } } : {}),
      scheduler: {
        now: () => 0,
        setTimeout(callback) { expire = callback; return 1; },
        clearTimeout() { cleared = true; },
      },
      async invoke(_name, _args, options) {
        expire();
        await Promise.resolve();
        throw options!.signal!.reason;
      },
    }).execute({ ...ctx, stderr: { async write() { throw failure; } } });
    await assert.rejects(Promise.resolve(running), limited ? { code: "EFBIG" } : failure);
    assert.ok(cleared);
  }
});
