import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { type ByteSource } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";
import { createExpandCommand, type ExpandCommandsOptions } from "./index.js";

async function run(specification: string, options: ExpandCommandsOptions = {}, signal = new AbortController().signal, input = "") {
  let stdout = "", stderr = "", reads = 0;
  const stdin: ByteSource = { async *[Symbol.asyncIterator]() {
    reads++;
    if (input) yield new TextEncoder().encode(input);
  } };
  const result = await createExpandCommand(options).execute({
    command: "expand", args: ["-t" + specification], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin, signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, reads };
}

for (const count of [1, 128, 256]) {
  const specification = Array.from({ length: count }, (_, index) => index + 1).join(",");
  test(`expand charges parsing and validation of ${count} stops`, async t => {
    const step = t.mock.method(Session.prototype, "step");
    const push = Array.prototype.push;
    const admissions: number[] = [];
    Array.prototype.push = function (...items) {
      if (items.length === 1 && typeof items[0] === "bigint") push.call(admissions, step.mock.callCount());
      return push.apply(this, items);
    };
    t.after(() => { Array.prototype.push = push; });
    const expectedWork = specification.length + 1 + count + 1; // scan, EOF, validation, stdin EOF
    const result = await run(specification, { limits: { maxSteps: expectedWork } });
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "", reads: 1 });
    assert.equal(step.mock.callCount(), expectedWork);
    assert.equal(admissions.length, count);
    let scanned = 0;
    assert.deepEqual(admissions, specification.split(",").map(stop => scanned += stop.length + 1));
  });
}

test("expand rejects a 256-stop list before retaining stops with one work unit", async t => {
  const step = t.mock.method(Session.prototype, "step");
  const push = Array.prototype.push;
  let retained = 0;
  Array.prototype.push = function (...items) {
    if (items.length === 1 && typeof items[0] === "bigint") retained++;
    return push.apply(this, items);
  };
  t.after(() => { Array.prototype.push = push; });
  const result = await run(Array.from({ length: 256 }, (_, index) => index + 1).join(","), { limits: { maxSteps: 1 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /step limit exceeded/u);
  assert.equal(result.stdout, "");
  assert.equal(result.reads, 0);
  assert.equal(step.mock.callCount(), 2);
  assert.equal(retained, 0);
});

for (const [name, specification] of [
  ["digits", "0".repeat(4096) + "4"],
  ["separators", ", \t".repeat(1366) + "4"],
  ["overflow digits", "9".repeat(4097)],
] as const) {
  test(`expand cancels ${name} at the existing 4096-step quantum`, async t => {
    const step = t.mock.method(Session.prototype, "step");
    const controller = new AbortController();
    const reason = new Error("cancel tab parsing");
    let checkpoints = 0;
    registerYieldCheckpoint(controller.signal, () => {
      checkpoints++;
      controller.abort(reason);
    });
    await assert.rejects(run(specification, {}, controller.signal), error => error === reason);
    assert.equal(checkpoints, 1);
    assert.equal(step.mock.callCount(), 4096);
  });
}

test("expand admits argument bytes before tab parsing or retaining stops", async t => {
  const step = t.mock.method(Session.prototype, "step");
  const specification = Array.from({ length: 256 }, (_, index) => index + 1).join(",");
  const split = String.prototype.split;
  t.mock.method(String.prototype, "split", function (this: string, ...args: Parameters<typeof split>) {
    assert.notEqual(String(this), specification, "do not eagerly split tab lists");
    return split.apply(this, args);
  });
  const result = await run(specification, { limits: { maxArgumentBytes: specification.length + 1 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /argument limit exceeded/u);
  assert.equal(step.mock.callCount(), 0);
  assert.equal(result.reads, 0);
  assert.equal((await run(specification, { limits: { maxArgumentBytes: specification.length + 2 } })).exitCode, 0);
});

test("expand preserves fixed, finite, absolute and relative tabs with sufficient work", async () => {
  for (const [specification, stdout] of [
    ["4", "a   b   c   d   e\n"],
    ["3,5", "a  b c d e\n"],
    ["3,5,/4", "a  b c  d   e\n"],
    ["3,5,+4", "a  b c   d   e\n"],
    ["3,, \t5", "a  b c d e\n"],
    ["0".repeat(128) + "4", "a   b   c   d   e\n"],
  ] as const) {
    assert.deepEqual(await run(specification, { limits: { maxSteps: 512 } }, undefined, "a\tb\tc\td\te\n"), {
      exitCode: 0, stdout, stderr: "", reads: 1,
    });
  }
});
