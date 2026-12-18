import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, RecordReader } from "safe-bash-table-text-engine/table-text/internal";
import { createJoinCommand } from "./index.js";

async function fixture(record: Uint8Array, args: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/empty", new Uint8Array());
  const controller = new AbortController();
  const stdout: number[] = [];
  const stderr: number[] = [];
  let live = 0;
  const context: CommandContext = {
    command: "join", args: [...args, "--nocheck-order", "-", "/empty"], cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs,
    stdin: toByteSource(record), signal: controller.signal,
    memoryBudget: { reserve(size) {
      live += size;
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= size; };
    } },
    stdout: { async write(bytes) { stdout.push(...bytes); } },
    stderr: { async write(bytes) { stderr.push(...bytes); } },
  };
  return { context, controller, stdout, stderr, get live() { return live; } };
}

function source(t: TestContext, record: Uint8Array) {
  // Hand one record directly to join, isolating split work from reader/output steps.
  let first = true;
  const steps = t.mock.method(Budget.prototype, "step");
  t.mock.method(RecordReader.prototype, "next", function (this: RecordReader) {
    if (!first) return undefined;
    first = false;
    this.budget.steps = Number.isFinite(this.budget.limits.maxSteps) ? this.budget.limits.maxSteps - 1 : 0;
    steps.mock.resetCalls();
    return record;
  });
  return {
    views: t.mock.method(record, "subarray"),
    steps,
  };
}

for (const delimiter of [undefined, "|", "界"]) {
  const args = delimiter === undefined ? [] : ["-t", delimiter];
  const label = delimiter ?? "blanks";
  for (const fields of [8, 16]) {
    test(`join charges split work without output: ${label}, ${fields} fields`, async t => {
      const record = new TextEncoder().encode(Array<string>(fields).fill("x").join(delimiter ?? " "));
      const { context, stdout, stderr } = await fixture(record, args);
      const { steps, views } = source(t, record);
      const result = await createJoinCommand({ limits: { maxSteps: 64 } }).execute(context);
      assert.equal(result.exitCode, 1);
      assert.ok(new TextDecoder().decode(Uint8Array.from(stderr)).includes("table-text step limit exceeded"));
      assert.deepEqual(stdout, []);
      assert.equal(steps.mock.callCount(), 2);
      assert.ok(views.mock.callCount() < fields);
    });
  }

  test(`join cancels during splitting at the existing quantum: ${label}`, async t => {
    t.mock.method(Date, "now", () => 0);
    t.mock.method(performance, "now", () => 0);
    const record = new TextEncoder().encode(Array<string>(2048).fill("xx").join(delimiter ?? " "));
    const run = await fixture(record, args);
    const { context, controller, stdout, stderr } = run;
    const { steps, views } = source(t, record);
    const reason = new Error("cancel split");
    const abort = setImmediate(() => controller.abort(reason));
    try {
      await assert.rejects(async () => createJoinCommand().execute(context), error => error === reason);
      assert.equal(run.live, 0);
      assert.equal(steps.mock.callCount(), 1024);
      assert.ok(views.mock.callCount() > 0);
      assert.ok(views.mock.callCount() < 2048, "abort precedes the complete field array");
      assert.deepEqual(stdout, []);
      assert.deepEqual(stderr, []);
    } finally { clearImmediate(abort); }
  });

  test(`join admits fields before constructing views: ${label}`, async t => {
    const record = new TextEncoder().encode(["aa", "bb", "cc"].join(delimiter ?? " "));
    const { context, stdout, stderr } = await fixture(record, args);
    const { views } = source(t, record);
    const result = await createJoinCommand({ limits: { maxFields: 2 } }).execute(context);
    assert.equal(result.exitCode, 1);
    assert.equal(views.mock.callCount(), 2);
    assert.deepEqual(stdout, []);
    assert.ok(new TextDecoder().decode(Uint8Array.from(stderr)).includes("table-text field limit exceeded"));
  });
}

for (const text of ["x".repeat(2048), " ".repeat(2048), "\u2003".repeat(2048)]) {
  test(`join cancels inside a single field or blank run: ${JSON.stringify(text[0])}`, async t => {
    t.mock.method(Date, "now", () => 0);
    t.mock.method(performance, "now", () => 0);
    const record = new TextEncoder().encode(text);
    const run = await fixture(record);
    const { context, controller } = run;
    const { steps, views } = source(t, record);
    const reason = new Error("cancel scan");
    const abort = setImmediate(() => controller.abort(reason));
    try {
      await assert.rejects(async () => createJoinCommand().execute(context), error => error === reason);
      assert.equal(run.live, 0);
      assert.equal(steps.mock.callCount(), 1024);
      assert.equal(views.mock.callCount(), 0);
    } finally { clearImmediate(abort); }
  });
}

for (const delimiter of [undefined, "|"]) {
  test(`join enforces split work through real input readers: ${delimiter ?? "blanks"}`, async () => {
    const record = new TextEncoder().encode(Array<string>(16).fill("x").join(delimiter ?? " ") + "\n");
    const { context, stdout, stderr } = await fixture(record, delimiter === undefined ? [] : ["-t", delimiter]);
    const result = await createJoinCommand({ limits: { maxSteps: 8 } }).execute(context);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(stdout, []);
    assert.ok(new TextDecoder().decode(Uint8Array.from(stderr)).includes("table-text step limit exceeded"));
  });
}


test("join denies field metadata before constructing any field views", async t => {
  const record = new TextEncoder().encode("a b c d e f g h");
  const { context } = await fixture(record);
  const { views } = source(t, record);
  let calls = 0;
  const denied = new Error("memory denied");
  const memoryBudget = { reserve(size: number) {
    // The real Budget owns the output buffer; the mocked reader owns no bytes.
    if (size === 16384 && calls++ === 0) return () => {};
    calls++;
    throw denied;
  } };
  const result = await createJoinCommand().execute({ ...context, memoryBudget });
  assert.equal(result.exitCode, 1);
  assert.ok(calls > 1);
  assert.equal(views.mock.callCount(), 0);
});
