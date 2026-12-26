import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes, toByteSource, type CommandContext, type ShellValue } from "safe-bash-contracts";
import { createDateCommand, type DateCommandsOptions } from "./index.js";

function fixture(args: ShellValue[], input = "", env = { LC_ALL: "C", TZ: "UTC" }) {
  const values = createCommandArguments(args);
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  let live = 0;
  const context: CommandContext = {
    command: "date", args: values.args, argumentValues: values, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
    stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
    memoryBudget: { reserve(bytes) {
      live += bytes;
      return () => { live -= bytes; };
    } },
  };
  return { context, get live() { return live; },
    get stdout() { return Buffer.concat(stdout).toString("hex"); },
    get stderr() { return Buffer.concat(stderr).toString(); } };
}

// Recorded GNU coreutils date bytes (LC_ALL=C, TZ=UTC), including UTF-8 controls.
for (const [formatHex, expected] of [
  ["2b41ff422546fe43", "41ff42313937302d30312d3031fe430a"],
  ["2b25ff2546", "25ff313937302d30312d30310a"],
  ["2bff255f3564fe", "ff2020202031fe0a"],
  ["2b4125465a", "41313937302d30312d30315a0a"],
  ["2bc3a92546", "c3a9313937302d30312d30310a"],
]) {
  const format = shellValueFromBytes(Buffer.from(formatHex!, "hex"));
  test(`date preserves format bytes ${formatHex}`, async () => {
    const run = fixture(["-u", "-d", "@0", format]);
    assert.equal((await createDateCommand().execute(run.context)).exitCode, 0);
    assert.equal(run.stdout, expected);
    assert.equal(run.stderr, "");
    assert.equal(run.live, 0);
  });
  for (const option of ["-f", "--file"]) {
    test(`date preserves ${formatHex} with ${option} and continues after invalid records`, async () => {
      const run = fixture(["-u", option, "/dates", format]);
      await writeFuseFile(run.context.fs, "/dates", new TextEncoder().encode("@0\ninvalid\n@0\n"));
      assert.equal((await createDateCommand().execute(run.context)).exitCode, 1);
      assert.equal(run.stdout, expected! + expected!);
      assert.match(run.stderr, /invalid/);
      assert.equal(run.live, 0);
    });
  }
}

test("raw literals coexist with Unicode locale names", async () => {
  const run = fixture(["-d", "@0", shellValueFromBytes(Buffer.from("2bff2541fe", "hex"))], "", { LC_ALL: "ja_JP", TZ: "UTC" });
  assert.equal((await createDateCommand().execute(run.context)).exitCode, 0);
  assert.equal(run.stdout, "ff" + Buffer.from("木曜日").toString("hex") + "fe0a");
  assert.equal(run.stderr, "");
  assert.equal(run.live, 0);
});

test("date selects the operand bytes after a BSD input operand with identical decoded text", async () => {
  const run = fixture(["-j", "-f", "+�", "+�", shellValueFromBytes(Buffer.from("2bff", "hex"))]);
  assert.equal((await createDateCommand({ clock: () => 0 }).execute(run.context)).exitCode, 0);
  assert.equal(run.stdout, "ff0a");
});

test("date counts raw argument and output bytes at their exact limits", async () => {
  const format = shellValueFromBytes(Buffer.from("2bff255f3564fe", "hex"));
  const options: DateCommandsOptions = { limits: { maxArgumentBytes: 11, maxOutputBytes: 8, maxFormatWidth: 5 } };
  const run = fixture(["-d", "@0", format]);
  assert.equal((await createDateCommand(options).execute(run.context)).exitCode, 0);
  assert.equal(run.stdout, "ff2020202031fe0a");
  for (const limits of [{ maxArgumentBytes: 10 }, { maxOutputBytes: 7 }, { maxFormatWidth: 4 }]) {
    const denied = fixture(["-d", "@0", format]);
    await assert.rejects(async () => createDateCommand({ limits }).execute(denied.context), { code: "EFBIG" });
    assert.equal(denied.stdout, "");
    assert.equal(denied.live, 0);
  }
});

test("raw batch formats obey cumulative output limits and retire their storage", async () => {
  const run = fixture(["-f", "-", shellValueFromBytes(Buffer.from("2bff2573", "hex"))], "@0\n@1\n");
  await assert.rejects(async () => createDateCommand({ limits: { maxOutputBytes: 3 } }).execute(run.context), { code: "EFBIG" });
  assert.equal(run.stdout, "ff300a");
  assert.equal(run.live, 0);
});

for (const outcome of ["write failure", "cancellation", "memory denial"] as const) {
  test(`raw date format storage retires after ${outcome}`, async () => {
    const run = fixture(["-d", "@0", shellValueFromBytes(Buffer.from("2bff2546", "hex"))]);
    const reason = { outcome };
    const controller = new AbortController();
    const context = { ...run.context, signal: controller.signal,
      stdout: { async write() {
        assert.ok(run.live > 0);
        if (outcome === "cancellation") controller.abort(reason);
        else throw reason;
      } },
      ...(outcome === "memory denial" ? { memoryBudget: { reserve() { throw reason; } } } : {}),
    };
    await assert.rejects(async () => createDateCommand().execute(context), error => error === reason);
    assert.equal(run.live, 0);
  });
}
