import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, type TextProgramOptions } from "safe-bash-io-engine/commands/text-programs/shared";
import { AwkRetention } from "./awk-retention.js";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkParser, builtinArities } from "./awk-syntax.js";
import { string } from "./awk-values.js";

function runtime(source: string, limits: TextProgramOptions = {}) {
  const controller = new AbortController();
  const retention = new AwkRetention(limits.maxRetainedBytes ?? Infinity, controller.signal);
  let stdout = "";
  const context: CommandContext = {
    command: "awk", args: [], argumentValues: createCommandArguments([]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write() {} },
  };
  const budget = new Budget(context, limits);
  const instance = new AwkRuntime(new AwkParser(source, builtinArities).parse(), context, budget, retention, [], []);
  return { instance, budget, retention, controller, stdout: () => stdout };
}

function observeBlankFields(t: TestContext) {
  const empty = string("");
  const push = Array.prototype.push;
  let slots = 0;
  Array.prototype.push = function (this: unknown[], ...values: unknown[]) {
    for (const value of values) if (value === empty) slots++;
    return Reflect.apply(push, this, values);
  };
  t.after(() => { Array.prototype.push = push; });
  return () => slots;
}

for (const assignment of ['NF=128', '$128="x"']) {
  for (const [limits, message] of [
    [{ maxSteps: 100, maxBufferBytes: 64, maxRetainedBytes: 64 }, /step limit exceeded/],
    [{ maxSteps: 100 }, /step limit exceeded/],
    [{ maxBufferBytes: 64 }, /text buffer limit exceeded/],
    [{ maxRetainedBytes: 64 }, /retained text limit exceeded/],
    [{ maxFields: 64 }, /invalid or excessive/],
  ] as const) test(`${assignment} admits ${JSON.stringify(limits)} before creating blank fields`, async t => {
    const run = runtime(`BEGIN { ${assignment} }`, limits);
    const slots = observeBlankFields(t);
    await assert.rejects(async () => await run.instance.runSyncOrAsync(), message);
    assert.equal(slots(), 0, "rejected extension must not materialize blank fields");
    assert.equal(run.retention.retainedBytes, 0);
  });
}

for (const ofs of ["", "::"]) {
  for (const [assignment, fields] of [
    ['NF=4', ['a', 'b', '', '']],
    ['$4="x"', ['a', 'b', '', 'x']],
    ['NF=1', ['a']],
    ['$1="x"', ['x', 'b']],
    ['NF=0', []],
  ] as const) test(`allowed ${assignment} preserves fields with OFS=${JSON.stringify(ofs)}`, async () => {
    const run = runtime(`BEGIN { $0="a b"; OFS="${ofs}"; ${assignment}; printf "%d:%s\\n", NF, $0 }`,
      { maxFields: 4, maxSteps: 200, maxBufferBytes: 32, maxRetainedBytes: 128 });
    assert.equal(await run.instance.runSyncOrAsync(), 0);
    assert.equal(run.stdout(), `${fields.length}:${fields.join(ofs)}\n`);
    assert.equal(run.retention.retainedBytes, 0);
  });
}

for (const assignment of ['NF=128', '$128="x"']) {
  test(`${assignment} checks work even when OFS is empty`, async t => {
    const run = runtime(`BEGIN { OFS=""; ${assignment} }`, { maxSteps: 100 });
    const slots = observeBlankFields(t);
    await assert.rejects(async () => await run.instance.runSyncOrAsync(), /step limit exceeded/);
    assert.equal(slots(), 0);
  });

  test(`${assignment} admits reconstruction bytes as work before extending`, async t => {
    const run = runtime(`BEGIN { OFS="::"; ${assignment} }`, { maxSteps: 200 });
    const slots = observeBlankFields(t);
    await assert.rejects(async () => await run.instance.runSyncOrAsync(), /step limit exceeded/);
    assert.equal(slots(), 0);
  });
}

for (const assignment of ['NF=513', '$513="x"']) {
  test(`${assignment} checks cancellation during admitted field construction`, async t => {
    const run = runtime(`BEGIN { OFS=""; ${assignment} }`);
    const slots = observeBlankFields(t);
    const failure = new Error("cancel field construction");
    const signal = run.controller.signal;
    const throwIfAborted = signal.throwIfAborted.bind(signal);
    t.mock.method(signal, "throwIfAborted", () => {
      if (slots() >= 4) run.controller.abort(failure);
      throwIfAborted();
    });
    await assert.rejects(async () => await run.instance.runSyncOrAsync(), error => error === failure);
    assert.ok(slots() < 513, "cancellation must stop construction before all fields exist");
    assert.equal(run.retention.retainedBytes, 0);
  });
}

for (const [assignment, expected] of [
  ['NF=128', '128:'], ['$128="x"', '128:x'],
] as const) test(`${assignment} permits empty separators within text budgets`, async () => {
  const run = runtime(`BEGIN { OFS=""; ${assignment}; printf "%d:%s", NF, $0 }`,
    { maxBufferBytes: 64, maxRetainedBytes: 64 });
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), expected);
  assert.equal(run.retention.retainedBytes, 0);
});

for (const [source, limits, message] of [
  ['OFS="...................."; NF=4', { maxBufferBytes: 64 }, /text buffer limit exceeded/],
  ['$4="' + 'x'.repeat(60) + '"', { maxBufferBytes: 64 }, /text buffer limit exceeded/],
  ['OFS=".........."; NF=4', { maxRetainedBytes: 64 }, /retained text limit exceeded/],
  ['$4="' + 'x'.repeat(20) + '"', { maxRetainedBytes: 64 }, /retained text limit exceeded/],
] as const) test(`extension includes existing and assigned field bytes: ${source}`, async t => {
  const run = runtime(`BEGIN { $0="abcd efgh"; ${source} }`, limits);
  const slots = observeBlankFields(t);
  await assert.rejects(async () => await run.instance.runSyncOrAsync(), message);
  assert.equal(slots(), 0);
  assert.equal(run.retention.retainedBytes, 0);
});

test("field reconstruction formats numbers and credits the replaced record", async () => {
  const run = runtime('BEGIN { $0="abcdefghijklmnop"; CONVFMT="%.2f"; $1=1/3; $3=2/3; NF=2; printf "%d:%s", NF, $0 }',
    { maxSteps: 200, maxBufferBytes: 32, maxRetainedBytes: 64 });
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), "2:0.33 ");
  assert.equal(run.retention.retainedBytes, 0);
});
