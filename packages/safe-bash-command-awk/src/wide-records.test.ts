import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, type TextProgramOptions } from "safe-bash-io-engine/commands/text-programs/shared";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkRetention } from "./awk-retention.js";
import { AwkParser, builtinArities } from "./awk-syntax.js";

function runtime(options: TextProgramOptions = {}) {
  const argumentValues = createCommandArguments([]);
  const controller = new AbortController();
  const context: CommandContext = {
    command: "awk", args: [], argumentValues, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const budget = new Budget(context, options);
  const retention = new AwkRetention(options.maxRetainedBytes ?? Infinity);
  const instance = new AwkRuntime(new AwkParser("BEGIN {}", builtinArities).parse(), context, budget, retention, [], []);
  return { instance, budget, retention, controller };
}

const record = "17\t" + "alpha beta ".repeat(100) + "23";

test("wide whitespace records only suspend when their checkpoint yields", () => {
  const { instance, budget } = runtime();
  let checkpoints = 0;
  budget.checkpointSync = () => { checkpoints++; return undefined; };
  assert.equal(instance["setRecordSliceSync"]("prefix" + record + "suffix", 6, 6 + record.length), undefined);
  assert.equal(checkpoints, Math.ceil(record.length / 256));
  assert.equal(instance["getFieldNumber"](1), 17);
  assert.equal(instance["getFieldNumber"](202), 23);
  assert.equal(instance["getFieldNumber"](203), 0);
  assert.equal(instance["getField"](0).kind, "string");
});

test("wide field scanning resumes without repeating checkpoints or losing fields", async () => {
  const { instance, budget } = runtime();
  let checkpoints = 0;
  budget.checkpointSync = () => { checkpoints++; return Promise.resolve(); };
  await instance["setRecordSliceSync"](record, 0, record.length);
  assert.equal(checkpoints, Math.ceil(record.length / 256));
  assert.equal(instance["getFieldNumber"](202), 23);
  assert.equal(instance["ensureFields"]().length, 202);
});

test("wide records enforce field counts even when the program only needs the first field", async () => {
  for (const maxFields of [201, 202]) {
    const { instance } = runtime({ maxFields });
    const set = async () => { await instance["setRecordSliceSync"](record, 0, record.length); };
    if (maxFields === 201) await assert.rejects(set, /field count limit exceeded/);
    else { await set(); assert.equal(instance["getFieldNumber"](1), 17); }
  }
});

test("wide records charge every field byte before executing and replace the previous charge", async () => {
  const { instance, retention } = runtime();
  const initial = retention.retainedBytes;
  const fieldBytes = 4 + 9 * 100;
  for (let i = 0; i < 2; i++) {
    await instance["setRecordSliceSync"](record, 0, record.length);
    assert.equal(retention.retainedBytes, initial + record.length + fieldBytes);
  }
  for (const extra of [-1, 0]) {
    const run = runtime({ maxRetainedBytes: initial + record.length + fieldBytes + extra });
    const set = async () => { await run.instance["setRecordSliceSync"](record, 0, record.length); };
    if (extra < 0) await assert.rejects(set, /retained text limit exceeded/);
    else await set();
  }
});

test("wide records stop at a cancelled checkpoint before publishing the record", async () => {
  const { instance, budget, controller } = runtime();
  const reason = new Error("cancel scanning");
  budget.checkpointSync = async () => { controller.abort(reason); controller.signal.throwIfAborted(); };
  await assert.rejects(async () => { await instance["setRecordSliceSync"](record, 0, record.length); }, error => error === reason);
});

for (const materialized of [false, true]) for (const replacement of ["short", "wide", "assigned"] as const) {
 test(`replacing a wide record releases cached field values: ${replacement}, materialized=${materialized}`, async () => {
  const { instance } = runtime();
  const first = "17 " + "retained".repeat(128);
  await instance["setRecordSliceSync"](first, 0, first.length);
  const cached = instance["getField"](2);
  if (materialized) instance["ensureFields"]();
  const next = replacement === "wide" ? "1 " + "next".repeat(128) : "1 next";
  if (replacement === "assigned") await instance["setRecordSync"](next, { kind: "string", text: next });
  else await instance["setRecordSliceSync"](next, 0, next.length);
  assert.equal(instance["lazyFields"].includes(cached), false);
  assert.equal(instance["rawFields"].includes(cached), false);
  assert.equal(instance["getFieldNumber"](1), 1);
 });
}

test("finishing a wide-record invocation releases cached field values", async () => {
 const { instance } = runtime();
 const first = "17 " + "retained".repeat(128);
 await instance["setRecordSliceSync"](first, 0, first.length);
 const cached = instance["getField"](2);
 assert.equal(await instance.runSyncOrAsync(), 0);
 assert.equal(instance["lazyFields"].includes(cached), false);
});
