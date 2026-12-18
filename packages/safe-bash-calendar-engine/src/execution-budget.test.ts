import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { parseDate, TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { command, CommandFailure, emit, settings } from "./time-env/shared.js";

function fixture(checkBudget?: () => void) {
  const argumentValues = createCommandArguments(["one", "two"]);
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "probe", args: argumentValues.args, argumentValues, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...(checkBudget ? { checkBudget } : {}),
  };
  return { context, get stdout() { return stdout; }, get stderr() { return stderr; } };
}

for (const reason of [{ denied: true }, false, undefined, new CommandFailure("budget", 2)]) {
  test(`shared entry preserves budget reason ${String(reason)} before argument access`, async () => {
    let calls = 0, handlers = 0;
    const run = fixture(() => { calls++; throw reason; });
    const definition = command("probe", settings({}), async () => { handlers++; return 0; });
    await assert.rejects(async () => definition.execute({ ...run.context, get args(): readonly string[] { return assert.fail("arguments scanned"); } }),
      error => Object.is(error, reason));
    assert.equal(calls, 1);
    assert.equal(handlers, 0);
    assert.equal(run.stderr, "");
  });

  test(`budget failures inside handlers cannot become diagnostics: ${String(reason)}`, async () => {
    let working = false, calls = 0;
    const run = fixture(() => { if (working && ++calls === 1) throw reason; });
    const definition = command("probe", settings({}), async context => {
      working = true;
      context.checkBudget?.();
      assert.fail("handler continued");
    });
    await assert.rejects(async () => definition.execute(run.context), error => Object.is(error, reason));
    assert.equal(calls, 1);
    assert.equal(run.stderr, "");
  });
}

test("shared argument scanning observes the budget between arguments", async () => {
  let calls = 0;
  const reason = { exhausted: true };
  const run = fixture(() => { if (++calls === 3) throw reason; });
  const definition = command("probe", settings({}), async () => { assert.fail("handler ran"); });
  await assert.rejects(async () => definition.execute(run.context), error => error === reason);
  assert.equal(calls, 3);
});

test("chunked output awaits writes and checks before the next write without translating budget failures", async () => {
  const reason = new CommandFailure("budget");
  let writes = 0;
  const run = fixture(() => { if (writes) throw reason; });
  const context = { ...run.context, stdout: { async write() { await Promise.resolve(); writes++; } } };
  await assert.rejects(emit(context, "x".repeat(16385), settings({}).limits, 2), error => error === reason);
  assert.equal(writes, 1);
  assert.equal(run.stderr, "");
});

test("pre-aborted commands reject before observing the budget", async () => {
  const reason = { aborted: true };
  const run = fixture(() => assert.fail("budget called"));
  const definition = command("probe", settings({}), async () => assert.fail("handler ran"));
  await assert.rejects(async () => definition.execute({ ...run.context, signal: AbortSignal.abort(reason) }), error => error === reason);
});

for (const count of [2, 8]) {
  test(`relative items observe the budget repeatedly (${count})`, () => {
    const reason = { exhausted: true };
    let calls = 0, clocks = 0;
    assert.throws(() => parseDate("1 second ".repeat(count), new TimeZone("UTC"), () => { clocks++; return 0n; },
      () => { if (++calls === count + 1) throw reason; }), error => error === reason);
    assert.equal(calls, count + 1);
    assert.equal(clocks, 0);
    assert.equal(parseDate("1 second ".repeat(count), new TimeZone("UTC"), () => 0n), BigInt(count) * 1000000000n);
  });

  test(`format directives observe the budget repeatedly (${count})`, () => {
    const reason = { exhausted: true };
    let calls = 0;
    assert.throws(() => formatDate("%s".repeat(count), 0n, new TimeZone("UTC"), settings({}).limits, "C", undefined,
      () => { if (++calls === count + 1) throw reason; }), error => error === reason);
    assert.equal(calls, count + 1);
    assert.equal(formatDate("%s".repeat(count), 0n, new TimeZone("UTC"), settings({}).limits), "0".repeat(count) + "\n");
  });
}
