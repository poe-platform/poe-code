import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSleepCommand } from "./index.js";

test("sleep help works through the standalone portable factory", async () => {
 const values = createCommandArguments(["--help"]);
 let output = "";
 const result = await createSleepCommand().execute({
  command: "sleep", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, output);
 assert.ok(output.length > 0);
});

// GNU coreutils 9.7 accepts positive infinity and overflowing durations and
// waits until interrupted. A manual scheduler records that behavior instantly.
for (const args of [["inf"], ["+Infinity"], ["INFd"], [" \t\n\r\v\f+Infinitys"], ["1e999999999999999999"], ["0x1p999999999999999999"], ["9007199254741"], ["9007199254740.991", ".001"]]) {
 test(`sleep ${args.join(" ")} waits in bounded cancellable chunks`, async () => {
  const controller = new AbortController();
  const reason = new Error("cancel long sleep");
  const steps: number[] = [];
  let callback: (() => void) | undefined;
  let output = "";
  const values = createCommandArguments(args);
  const pending = Promise.resolve(createSleepCommand({ maxTimerMilliseconds: 7, scheduler: {
   now: () => 0,
   setTimeout(fn, ms) { callback = fn; steps.push(ms); return fn; },
   clearTimeout() { callback = undefined; },
  } }).execute({
   command: "sleep", args: values.args, argumentValues: values, cwd: "/", env: {},
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
   stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
   signal: controller.signal,
  }));
  const rejected = assert.rejects(pending, error => error === reason);
  try {
   assert.deepEqual(steps, [7]);
   callback!();
   assert.deepEqual(steps, [7, 7]);
   assert.equal(output, "");
  } finally {
   controller.abort(reason);
   await rejected;
  }
  assert.equal(callback, undefined);
 });
}

for (const args of [["0"], ["0.001"], ["inf", "bad"], ["1e999", "--", "-1"], ["NaN"], ["infsuffix"]]) {
 test(`sleep validates all operands: ${args.join(" ")}`, async () => {
  const values = createCommandArguments(args);
  let output = "";
  const steps: number[] = [];
  const result = await createSleepCommand({ scheduler: {
   now: () => 0,
   setTimeout(fn, ms) { steps.push(ms); queueMicrotask(fn); return fn; },
   clearTimeout() {},
  } }).execute({
   command: "sleep", args: values.args, argumentValues: values, cwd: "/", env: {},
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
   stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  const valid = args[0] === "0" || args[0] === "0.001";
  assert.equal(result.exitCode, valid ? 0 : 1);
  assert.equal(output, valid ? "" : `sleep: invalid time interval '${args.at(-1)}'\nTry 'sleep --help' for more information.\n`);
  assert.deepEqual(steps, args[0] === "0.001" ? [1] : []);
 });
}

// GNU coreutils 9.7 documents summing floating-point seconds before waiting.
// Record scheduler requests instead of depending on host timer precision.
for (const [args, expected] of [
 [["1234e-3", "567.89e-6"], [1234.5678899999998]],
 [["1e-1000000"], []],
 [["0.0001"], [0.1]],
 [["1e-324"], []],
 [["2.0625"], [2000, 62.5]],
 [["0x1p1"], [2000]],
 [["0x1p-12"], [0.244140625]],
 [["0x1p-1000000"], []],
 [["0.00001m"], [0.6000000000000001]],
 [["0.001"], [1]],
 [[" \t\n\r\v\f0.001"], [1]],
 [[" \t\n\r\v\f0x1p-12"], [0.244140625]],
 [["0"], []],
] as const) {
 test(`sleep preserves floating-point duration: ${args.join(" ")}`, async () => {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const steps: number[] = [];
  const result = await createSleepCommand({ maxTimerMilliseconds: 2000, scheduler: {
   now: () => 0,
   setTimeout(fn, ms) { steps.push(ms); queueMicrotask(fn); return fn; },
   clearTimeout() {},
  } }).execute({
   command: "sleep", args: values.args, argumentValues: values, cwd: "/", env: {},
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(stdout, "");
  assert.equal(stderr, "");
  assert.deepEqual(steps, expected);
 });
}
