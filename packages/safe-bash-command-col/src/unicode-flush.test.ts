import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, type ByteSource } from "safe-bash-contracts";
import { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";
import { createColCommand, type ColCommandsOptions } from "./index.js";

const text = "名\b語\te\u0301\x0elq\x0f\nA\x1b8²\x1b9\r界\n";
const cases = [
  { args: [], stdout: "名\b\b語\té\x0elq\n\x0fA\b界²\n", steps: 68, record: 17 },
  { args: ["-b"], stdout: "語\te\x0elq\n\x0f界\n", steps: 59, record: 11 },
  { args: ["-f"], stdout: "名\b\b語\té\x0elq\x1b9\r \x0f²\x1b9\rA\b界\n", steps: 80, record: 17 },
];

async function run(args: string[], input: ByteSource, options: ColCommandsOptions = {},
  write?: (bytes: Uint8Array) => Promise<void>, signal = new AbortController().signal) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createColCommand(options).execute({
    command: "col", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: input,
    stdout: { write: write ?? (async bytes => { stdout.push(bytes.slice()); }) },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal,
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

function source(chunkSize = Infinity): ByteSource {
  return { async *[Symbol.asyncIterator]() {
    const bytes = Buffer.from(text);
    for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
  } };
}

for (const expected of cases) test(`col ${expected.args} preserves Unicode flush charges and retained bytes`, async t => {
  let steps = 0, record = 0;
  const step = Session.prototype.step, check = Session.prototype.check;
  t.mock.method(Session.prototype, "step", function(this: Session, count = 1) {
    steps += count;
    return step.call(this, count);
  });
  t.mock.method(Session.prototype, "check", function(this: Session, size: number, maximum: number, label: string) {
    if (label === "record") record = Math.max(record, size);
    return check.call(this, size, maximum, label);
  });
  const result = await run(expected.args, source(), { limits: { maxSteps: expected.steps, maxRecordBytes: expected.record } });
  assert.deepEqual(result, { exitCode: 0, stdout: expected.stdout, stderr: "" });
  assert.equal(steps, expected.steps);
  assert.equal(record, expected.record);
  for (const limits of [{ maxSteps: expected.steps - 1 }, { maxRecordBytes: expected.record - 1 }]) {
    assert.equal((await run(expected.args, source(), { limits })).exitCode, 1);
  }
});

for (const expected of cases) test(`col ${expected.args} preserves Unicode output across every byte boundary`, async () => {
  for (const chunkSize of [1, 2, 3, 7]) {
    assert.deepEqual(await run(expected.args, source(chunkSize), { limits: { maxChunkBytes: chunkSize } }),
      { exitCode: 0, stdout: expected.stdout, stderr: "" });
  }
});

for (const expected of cases) for (const pipe of [true, false]) test(`col ${expected.args} stops exactly at Unicode sink ${pipe ? "refusal" : "error"}`, async () => {
  const bytes = Buffer.from(expected.stdout);
  for (let refuse = 0; refuse < bytes.length; refuse++) {
    let calls = 0, closed = false;
    const accepted: Uint8Array[] = [];
    const input: ByteSource = { async *[Symbol.asyncIterator]() {
      try { yield* source(1); } finally { closed = true; }
    } };
    const result = await run(expected.args, input, { limits: { maxChunkBytes: 1 } }, async chunk => {
      assert.equal(chunk.length, 1);
      if (calls++ === refuse) throw pipe ? new FsError("EPIPE") : new Error("sink refused");
      accepted.push(chunk.slice());
    });
    assert.equal(result.exitCode, pipe ? 141 : 1);
    assert.equal(result.stderr, pipe ? "" : "col: internal error\n");
    assert.deepEqual(Buffer.concat(accepted), bytes.subarray(0, refuse));
    assert.equal(calls, refuse + 1);
    assert.ok(closed);
  }
});

for (const args of [[], ["-b"], ["-f"]]) test(`col ${args} cancels at a Unicode flush checkpoint`, async t => {
  const controller = new AbortController(), reason = new Error("cancel Unicode flush");
  let flushing = false, steps = 0, closed = false;
  const step = Session.prototype.step;
  t.mock.method(Session.prototype, "step", function(this: Session, count = 1) {
    if (flushing) steps += count;
    const pending = step.call(this, count);
    if (flushing && pending) controller.abort(reason);
    return pending;
  });
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    try { yield Buffer.from("界é\b語".repeat(3000)); flushing = true; }
    finally { closed = true; }
  } };
  await assert.rejects(run(args, input, {}, undefined, controller.signal), error => error === reason);
  assert.ok(closed);
  assert.ok(steps > 0 && steps <= 4096);
});
