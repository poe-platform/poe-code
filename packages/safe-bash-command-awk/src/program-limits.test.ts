import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { AwkParser } from "./awk-syntax.js";
import { createAwkCommand, type AwkLimits } from "./index.js";

async function run(args: string[], limits: AwkLimits = {}, files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    for (const [path, content] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(content));
    const values = createCommandArguments(args);
    const result = await createAwkCommand(limits).execute({
      command: "awk", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

const first = 'BEGIN { print "first" }';
const second = 'BEGIN { print "second" }';
const files = { "/first.awk": first, "/second.awk": second, "/input": "" };
for (const [name, args, count, stdout] of [
  ["inline", [first], 3, "first\n"],
  ["field-separator fast path", ["-F:", first, "/input"], 3, "first\n"],
  ["aggregated -e", ["-e", first, "-e", second], 6, "first\nsecond\n"],
  ["aggregated -f", ["-f", "/first.awk", "-f", "/second.awk"], 6, "first\nsecond\n"],
  ["mixed sources", ["-e", first, "-f", "/second.awk"], 6, "first\nsecond\n"],
  ["included source", [first + '\n@include "/second.awk"'], 6, "first\nsecond\n"],
] as const) {
  test(`${name} accepts exactly the instruction limit`, async () => {
    assert.deepEqual(await run([...args], { maxProgramInstructions: count }, files), { exitCode: 0, stdout, stderr: "" });
  });
  test(`${name} rejects before executing any over-limit program`, async () => {
    const result = await run([...args], { maxProgramInstructions: count - 1 }, files);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /program instruction limit exceeded/);
  });
}

test("the reported assignment program respects a one-instruction limit", async () => {
  const result = await run(["BEGIN { x=1; x=2; x=3; print x }"], { maxProgramInstructions: 1 });
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /program instruction limit exceeded/);
});

for (const maxProgramInstructions of [undefined, Infinity]) test(`instruction limit ${maxProgramInstructions} stays unbounded`, async () => {
  const source = `BEGIN { ${'x++;'.repeat(2000)} print x }`;
  assert.deepEqual(await run([source], maxProgramInstructions === undefined ? {} : { maxProgramInstructions }), { exitCode: 0, stdout: "2000\n", stderr: "" });
});

for (const source of [
  `BEGIN { ${"{".repeat(10000)}`,
  `BEGIN { print ${"(".repeat(10000)}`,
  `BEGIN { print ${"!".repeat(10000)}`,
  `BEGIN { ${"x=".repeat(10000)}`,
  `BEGIN { print ${"1+".repeat(10000)} unsupported@ }`,
]) test(`rejects oversized syntax before reaching its unfinished tail: ${source.slice(0, 25)}`, async () => {
  const result = await run([source], { maxProgramInstructions: 8 });
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /program instruction limit exceeded/);
});

for (const [source, count] of [
  ["{}", 2],
  ["1", 3],
  ["function f(a,b) {}", 4],
  ["BEGIN { print (1) }", 4],
  ["BEGIN { x=1+2 }", 7],
  ["BEGIN { a[1][2] }", 6],
  ["BEGIN { print 1?2:3 }", 6],
  ["BEGIN { switch(1) { case 1: print 2; default: print 3 } }", 10],
] as const) test(`counts syntax instructions before allocation: ${source}`, () => {
  const context = { signal: new AbortController().signal } as CommandContext;
  const budget = new Budget(context, { maxProgramInstructions: count });
  assert.doesNotThrow(() => new AwkParser(source, undefined, undefined, budget).parse());
  const smaller = new Budget(context, { maxProgramInstructions: count - 1 });
  assert.throws(() => new AwkParser(source, undefined, undefined, smaller).parse(), /program instruction limit exceeded/);
});

for (const source of [
  "#" + "x".repeat(200),
  'BEGIN { print "' + "x".repeat(200) + '" }',
  "BEGIN { print /" + "x".repeat(200) + "/ }",
  "BEGIN { " + "x++;".repeat(50) + " }",
]) test(`lexing and parsing enforce work and cancellation: ${source.slice(0, 20)}`, () => {
  const controller = new AbortController();
  const context = { signal: controller.signal } as CommandContext;
  // Source admission succeeds; scanning or parsing must exhaust the remaining work.
  const budget = new Budget(context, { maxSteps: source.length + 40 });
  assert.throws(() => new AwkParser(source, undefined, undefined, budget).parse(), /execution step limit exceeded/);
  const cancellable = new Budget(context, {});
  const step = cancellable.step.bind(cancellable);
  const reason = new Error("cancel parsing");
  cancellable.step = (count = 1) => {
    if (cancellable.stepsUsed > source.length + 40) controller.abort(reason);
    step(count);
  };
  assert.throws(() => new AwkParser(source, undefined, undefined, cancellable).parse(), error => error === reason);
});

test("array-parameter inference shares parsing work and cancellation limits", () => {
  const source = "function first(a) { second(a) } function second(b) { third(b) } function third(c) { c[1]=1 }";
  const controller = new AbortController();
  const context = { signal: controller.signal } as CommandContext;
  const complete = new Budget(context, {});
  const program = new AwkParser(source, undefined, undefined, complete).parse();
  assert.ok(program.functions.get("first")!.arrays.has("a"));
  const limited = new Budget(context, { maxSteps: complete.stepsUsed - 1 });
  assert.throws(() => new AwkParser(source, undefined, undefined, limited).parse(), /execution step limit exceeded/);
  const cancellable = new Budget(context, {});
  const step = cancellable.step.bind(cancellable);
  const reason = new Error("cancel inference");
  cancellable.step = (count = 1) => {
    if (cancellable.stepsUsed === complete.stepsUsed - 1) controller.abort(reason);
    step(count);
  };
  assert.throws(() => new AwkParser(source, undefined, undefined, cancellable).parse(), error => error === reason);
});
