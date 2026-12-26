import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { csvgrep, parseCsvgrepArguments, CsvBudget } from "./index.js";
import { nativeSource } from "./test-filesystem.js";

async function fixture(args: string[]) {
  const events: string[] = [], out: number[] = [], err: number[] = [];
  const fs = await nativeSource([], () => { throw new Error("unexpected file read"); });
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => { events.push("lookup"); return lookup(...args); };
  const context: CommandContext = {
    command: "csvgrep", args, cwd: "/vfs", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { events.push("stdin"); throw new Error("unexpected stdin acquisition"); } },
    stdout: { async write(bytes) { out.push(...bytes); } },
    stderr: { async write(bytes) { err.push(...bytes); } }
  };
  return { context, events, out, err,
    output: () => new TextDecoder().decode(Uint8Array.from(out)),
    error: () => new TextDecoder().decode(Uint8Array.from(err)) };
}

// Recorded csvkit 2.2.0 argparse controls: help exits during action execution;
// unknown options and extra operands are rejected only after actions finish.
for (const args of [
  ["--help"], ["-h"], ["--help", "--not-real"],
  ["--help", "--columns"], ["--help", "one", "two"],
  ["--help", "--file", "/missing"], ["--not-real", "--help"],
  ["one", "two", "--help"], ["-Xh", "--help"], ["-aX", "--help"],
]) test(`help action stops parsing: ${args.join(" ")}`, async () => {
  const f = await fixture(args);
  const result = await csvgrep(f.context, undefined, {
    limits: { inputBytes: 0, outputBytes: 2048, argumentBytes: 512, work: 10000, retainedBytes: 16384 }
  });
  assert.equal(result.exitCode, 0, f.error());
  assert.match(f.output(), /^usage: csvgrep/);
  assert.equal(f.error(), "");
  assert.deepEqual(f.events, []);
  assert.equal(result.accounting.inputBytes, 0);
  assert.equal(result.accounting.outputBytes, f.out.length);
  assert.ok(result.accounting.outputBytes <= 2048);
  assert.ok(result.accounting.argumentBytes <= 512);
  assert.ok(result.accounting.work <= 10000);
  assert.equal(result.accounting.retainedBytes, 0);
});

for (const [args, diagnostic] of [
  [["--columns", "--help"], "Expected a value for --columns"],
  [["--quoting=bad", "--help"], "Invalid quoting value"],
  [["--not-real", "--columns", "--help"], "Expected a value for --columns"],
  [["one", "two", "--quoting=bad", "--help"], "Invalid quoting value"],
  [["--help=bad"], "--help does not accept a value"],
  [["--not-real"], "Unsupported option --not-real"],
  [["one", "two"], "Only one CSV operand is accepted"],
  [["--", "--help", "extra"], "Only one CSV operand is accepted"],
] satisfies [string[], string][]) test(`argument errors retain precedence: ${args.join(" ")}`, async () => {
  const f = await fixture(args);
  assert.equal((await csvgrep(f.context)).exitCode, 2);
  assert.equal(f.output(), "");
  assert.equal(f.error(), `error: ${diagnostic}\n`);
  assert.deepEqual(f.events, []);
});

test("a match-file error before help still opens the file first", async () => {
  const f = await fixture(["-f", "/missing", "--help"]);
  assert.equal((await csvgrep(f.context)).exitCode, 2);
  assert.equal(f.output(), "");
  assert.match(f.error(), /argument -f\/--file:.*\[Errno 2\] No such file or directory/);
  assert.deepEqual(f.events, ["lookup"]);
});

test("help cannot bypass argument, work or output limits", async () => {
  for (const limits of [{ argumentBytes: 1 }, { work: 1 }, { outputBytes: 1 }]) {
    const f = await fixture(["--help", "--not-real"]);
    const result = await csvgrep(f.context, undefined, { limits });
    assert.equal(result.exitCode, 1);
    assert.equal(f.output(), "");
    assert.deepEqual(f.events, []);
    for (const [key, limit] of Object.entries(limits))
      assert.ok(result.accounting[key as keyof typeof limits] <= limit);
  }
});

test("public argument parser uses the same help action ordering", () => {
  const budget = new CsvBudget({}, new AbortController().signal);
  assert.equal(parseCsvgrepArguments(["--not-real", "--help", "--columns"], budget).help, true);
  assert.throws(() => parseCsvgrepArguments(["--columns", "--help"], budget), /Expected a value/);
});
