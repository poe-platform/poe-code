import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { CommandFailure } from "safe-bash-calendar-engine/time-env/shared";
import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { createDateCommand } from "./index.js";
import { adjustDate, parseAdjustment } from "./adjustments.js";
import { parseFormattedDate } from "./input-format.js";

function fixture(args: string[], chunks = ["@0\n", "@1\n"]) {
  const argumentValues = createCommandArguments(args);
  let pulls = 0, closes = 0, stdout = "", stderr = "";
  const context: CommandContext = {
    command: "date", args: argumentValues.args, argumentValues, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try { for (const chunk of chunks) { pulls++; yield new TextEncoder().encode(chunk); } }
      finally { closes++; }
    } },
    stdout: { async write(bytes) { await Promise.resolve(); stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, get pulls() { return pulls; }, get closes() { return closes; },
    get stdout() { return stdout; }, get stderr() { return stderr; } };
}

for (const reason of [{ denied: true }, false, undefined, new CommandFailure("budget", 2)]) {
  for (const args of [["+%s"], ["-r", "/reference", "+%s"], ["-f", "-", "+%s"], ["-f", "/input", "+%s"]]) {
    test(`date rejects before clock, filesystem or input: ${args.join(" ")}, ${String(reason)}`, async () => {
      const run = fixture(args);
      let checks = 0;
      await assert.rejects(async () => createDateCommand({ clock() { assert.fail("clock read"); } }).execute({
        ...run.context,
        fs: new Proxy(run.context.fs, { get() { assert.fail("filesystem accessed"); } }),
        checkBudget() { checks++; throw reason; },
      }), error => Object.is(error, reason));
      assert.equal(checks, 1);
      assert.equal(run.pulls, 0);
      assert.equal(run.stdout, "");
      assert.equal(run.stderr, "");
    });
  }

  for (const chunks of [["@0\n", "@1\n"], ["@0\n@1\n"]]) {
    test(`date stops after the first awaited write and closes input: ${chunks.length} chunks, ${String(reason)}`, async () => {
      const run = fixture(["-f", "-", "+%s"], chunks);
      let rejections = 0;
      await assert.rejects(async () => createDateCommand().execute({ ...run.context, checkBudget() {
        if (run.stdout && rejections++ === 0) throw reason;
      } }), error => Object.is(error, reason));
      assert.equal(run.stdout, "0\n");
      assert.equal(run.stderr, "");
      assert.equal(run.pulls, 1);
      assert.equal(run.closes, 1);
      assert.equal(rejections, 1, "a denying hook is not retried");
    });
  }
}

test("date preserves budget-free streamed output and cleanup", async () => {
  const run = fixture(["-f", "-", "+%s"]);
  assert.equal((await createDateCommand().execute(run.context)).exitCode, 0);
  assert.equal(run.stdout, "0\n1\n");
  assert.equal(run.stderr, "");
  assert.equal(run.pulls, 2);
  assert.equal(run.closes, 1);
});

for (const count of [2, 8]) {
  test(`BSD date adjustments check each item (${count})`, () => {
    let calls = 0;
    const reason = { exhausted: true };
    assert.throws(() => adjustDate(0n, Array.from({ length: count }, () => parseAdjustment("+1S")), new TimeZone("UTC"),
      () => { if (++calls === count) throw reason; }), error => error === reason);
    assert.equal(calls, count);
  });

  test(`BSD date input directives check repeated work (${count})`, () => {
    let calls = 0;
    const reason = { exhausted: true };
    assert.throws(() => parseFormattedDate("01".repeat(count), "%S".repeat(count), new TimeZone("UTC"), () => 0n,
      () => { if (++calls === count + 1) throw reason; }), error => error === reason);
    assert.equal(calls, count + 1);
  });
}

for (const reason of [{ denied: true }, false, new CommandFailure("budget")]) {
  test(`date forwards parser budgets without diagnosing a rejected record: ${String(reason)}`, async t => {
    const run = fixture(["-f", "-", "+%s"], ["1 second 1 second\n"]);
    let parsing = false, calls = 0;
    const decode = TextDecoder.prototype.decode;
    t.mock.method(TextDecoder.prototype, "decode", function (this: TextDecoder, ...args: Parameters<typeof decode>) {
      const value = decode.apply(this, args);
      parsing = true;
      return value;
    });
    await assert.rejects(async () => createDateCommand().execute({ ...run.context, checkBudget() {
      if (parsing && ++calls === 3) throw reason;
    } }), error => Object.is(error, reason));
    assert.equal(calls, 3);
    assert.equal(run.stdout, "");
    assert.equal(run.stderr, "");
    assert.equal(run.closes, 1);
  });
}

test("date forwards formatter budgets between directives", async t => {
  const run = fixture(["-d", "@0", "+%s%s%s"]);
  const reason = { exhausted: true };
  let formatting = false, calls = 0;
  const fields = TimeZone.prototype.fields;
  t.mock.method(TimeZone.prototype, "fields", function (this: TimeZone, ...args: Parameters<typeof fields>) {
    formatting = true;
    return fields.apply(this, args);
  });
  await assert.rejects(async () => createDateCommand().execute({ ...run.context, checkBudget() {
    if (formatting && ++calls === 2) throw reason;
  } }), error => error === reason);
  assert.equal(calls, 2);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "");
});
