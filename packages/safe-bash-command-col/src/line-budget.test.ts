import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";
import { createColCommand, type ColCommandsOptions } from "./index.js";
import cases from "./lines-cases.json" with { type: "json" };

const unread: ByteSource = {
  [Symbol.asyncIterator]() { assert.fail("argument handling must not consume stdin"); },
};

async function run(args: string[], options: ColCommandsOptions = {}, signal = new AbortController().signal, stdin = unread) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createColCommand(options).execute({
    command: "col", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal,
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

for (const [name, prefix] of [["leading zeros", "0".repeat(8192)], ["ASCII whitespace", " \t\n\r\v\f".repeat(1366)]]) {
  test(`col charges ${name} before help and stops at the work budget`, async t => {
    const step = t.mock.method(Session.prototype, "step");
    const result = await run(["-l", prefix + "1", "--help"], { limits: { maxSteps: 1 } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /step limit exceeded/u);
    assert.equal(step.mock.callCount(), 2, "stop at the first unadmitted character");
  });

  test(`col retains ${name}, line counts, and repeated -l order with sufficient work`, async () => {
    const fixture = cases.find(item => item.name === "flush margin 17")!;
    const expected = { exitCode: 0, stdout: fixture.stdout, stderr: fixture.stderr };
    for (const args of [["-l", prefix + "1"], ["-l64", "-l", prefix + "1"]]) {
      assert.deepEqual(await run(args, { limits: { maxSteps: 20000 } }, undefined, toByteSource(fixture.input)), expected);
    }
    const help = await run(["-l", prefix + "1", "--help"], { limits: { maxSteps: 20000 } });
    assert.equal(help.exitCode, 0);
    assert.match(help.stdout, /Usage:/u);
    assert.equal(help.stderr, "");
  });

  test(`col rejects a malformed last digit after ${name} without reading stdin`, async () => {
    const value = prefix + "1x";
    const result = await run(["-l", value, "-l1", "--help"], { limits: { maxSteps: 20000 } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("col: bad -l argument: '"));
    assert.ok(result.stderr.endsWith("1x'\n"));
  });

  test(`col cancels ${name} at the first 4096-unit checkpoint`, async t => {
    const controller = new AbortController();
    const reason = new Error("cancel numeric parsing");
    const step = t.mock.method(Session.prototype, "step");
    let checkpoints = 0;
    registerYieldCheckpoint(controller.signal, () => {
      checkpoints++;
      assert.equal(step.mock.callCount() + 1, 4096);
      controller.abort(reason);
    });
    await assert.rejects(run(["-l", prefix + "1", "--help"], {}, controller.signal), error => error === reason);
    assert.equal(checkpoints, 1);
    assert.equal(step.mock.callCount(), 4096);
  });
}

test("col charges repeated line counts against one shared budget", async () => {
  const value = "0".repeat(2999) + "1";
  const result = await run(["-l", value, "-l", value, "--help"], { limits: { maxSteps: 5000 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /step limit exceeded/u);
});

test("col does not expand numeric arguments into a character array", async t => {
  const value = "0".repeat(8192) + "1";
  const iterator = String.prototype[Symbol.iterator];
  t.after(() => { String.prototype[Symbol.iterator] = iterator; });
  String.prototype[Symbol.iterator] = function (this: string) {
    assert.notEqual(String(this), value, "numeric validation must not materialize the argument");
    return iterator.call(this);
  };
  assert.equal((await run(["-l", value, "--help"])).exitCode, 0);
});

test("col preserves exact argument-byte admission before numeric parsing", async () => {
  const args = ["-l", " \t+" + "0".repeat(8192) + "1", "--help"];
  const bytes = args.reduce((sum, value) => sum + Buffer.byteLength(value), 0);
  assert.equal((await run(args, { limits: { maxArgumentBytes: bytes } })).exitCode, 0);
  const rejected = await run(args, { limits: { maxArgumentBytes: bytes - 1 } });
  assert.equal(rejected.exitCode, 1);
  assert.match(rejected.stderr, /argument limit exceeded/u);
});

test("col admits each numeric character before visiting it and bounds uninterrupted scanning", async t => {
  const value = "0".repeat(8192) + "1";
  const step = Session.prototype.step, charCodeAt = String.prototype.charCodeAt;
  let charged = 0, visited = 0, interval = 0;
  const checkpoints: number[] = [];
  t.mock.method(Session.prototype, "step", function (this: Session, count = 1) {
    charged += count;
    return step.call(this, count);
  });
  t.mock.method(String.prototype, "charCodeAt", function (this: string, index: number) {
    // Argument-byte admission runs independently, before the first parser step.
    if (charged && String(this) === value) {
      visited++;
      interval++;
      assert.ok(visited <= charged, "charge before inspecting the character");
      assert.ok(interval <= 4096, "yield within the existing quantum");
    }
    return charCodeAt.call(this, index);
  });
  const controller = new AbortController();
  registerYieldCheckpoint(controller.signal, () => { checkpoints.push(visited); interval = 0; });
  const result = await run(["-l", value, "--help"], {}, controller.signal);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(visited, value.length);
  assert.deepEqual(checkpoints, [4095, 8191]);
});
