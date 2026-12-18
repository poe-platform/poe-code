import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { createAwkCommand, type AwkCommandsOptions } from "./index.js";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkRetention } from "./awk-retention.js";
import { AwkParser, builtinArities } from "./awk-syntax.js";

function invocation(args: string[]) {
  let stdout = "", stderr = "";
  const argumentValues = createCommandArguments(args);
  const context: CommandContext = {
    command: "awk", args: argumentValues.args, argumentValues, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  };
  return { context, output: () => ({ stdout, stderr }) };
}

// GNU awk 5.2.1: entries contain their function names; unknown reads and all
// mutations fail, including mutations through function parameters.
for (const [name, program, stdout] of [
  ["membership", 'function f() { return 1 } BEGIN { print ("length" in FUNCTAB), ("f" in FUNCTAB), ("absent" in FUNCTAB); print FUNCTAB["length"], FUNCTAB["f"], typeof(FUNCTAB) }', "1 1 0\nlength f array\n"],
  ["iteration", 'function f() {} BEGIN { for (name in FUNCTAB) { if (name != FUNCTAB[name]) bad++; n++ }; print n == length(FUNCTAB), bad+0, ("f" in FUNCTAB), ("print" in FUNCTAB) }', "1 0 1 0\n"],
  ["array argument", 'function read(a) { print ("read" in a), a["length"] } BEGIN { read(FUNCTAB) }', "1 length\n"],
  ["sorted copy", 'BEGIN { n=asorti(FUNCTAB,a); print n == length(FUNCTAB), a[1], FUNCTAB["length"] }', "1 and length\n"],
  ["extension disabled", 'BEGIN { print ("ord" in FUNCTAB), ("chr" in FUNCTAB) }', "0 0\n"],
  ["extension directive", '@load "ordchr"\nBEGIN { print FUNCTAB["ord"], FUNCTAB["chr"], chr(65) }', "ord chr A\n"],
  ["namespace", '@namespace "demo"\nfunction f() {} BEGIN { print FUNCTAB["demo::f"], ("f" in FUNCTAB), FUNCTAB["length"] }', "demo::f 0 length\n"],
] as const) test(`FUNCTAB ${name}`, async () => {
  const run = invocation([program]);
  const result = await createAwkCommand().execute(run.context);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(run.output(), { stdout, stderr: "" });
});

test("FUNCTAB enumerates every enabled builtin and user function", async () => {
  const run = invocation(['function f() {} BEGIN { for(name in FUNCTAB) print name }']);
  assert.equal((await createAwkCommand().execute(run.context)).exitCode, 0);
  assert.deepEqual(run.output().stdout.trim().split("\n").sort(), [...Object.keys(builtinArities), "f"].sort());
  assert.equal(run.output().stderr, "");
});

for (const args of [["-l", "ordchr"], ["--load=ordchr.so"]]) test(`FUNCTAB extension selector ${args.join(" ")}`, async () => {
  const run = invocation([...args, 'BEGIN { print FUNCTAB["ord"], FUNCTAB["chr"] }']);
  assert.equal((await createAwkCommand().execute(run.context)).exitCode, 0);
  assert.deepEqual(run.output(), { stdout: "ord chr\n", stderr: "" });
});

for (const program of [
  'BEGIN { FUNCTAB["length"]="changed" }',
  'BEGIN { FUNCTAB["missing"]=1 }',
  'BEGIN { FUNCTAB["length"]++ }',
  'BEGIN { FUNCTAB["length"]+=1 }',
  'BEGIN { FUNCTAB=1 }',
  'BEGIN { FUNCTAB++ }',
  'BEGIN { delete FUNCTAB["length"] }',
  'BEGIN { delete FUNCTAB["missing"] }',
  'BEGIN { delete FUNCTAB }',
  'BEGIN { print FUNCTAB["missing"] }',
  'BEGIN { FUNCTAB["missing"][1]=1 }',
  'BEGIN { split("", FUNCTAB) }',
  'BEGIN { split("x", a, /x/, FUNCTAB) }',
  'BEGIN { patsplit("", FUNCTAB, /x/) }',
  'BEGIN { match("x", /x/, FUNCTAB) }',
  'BEGIN { asort(FUNCTAB) }',
  'BEGIN { asorti(a, FUNCTAB) }',
  'BEGIN { sub(/z/, "x", FUNCTAB["length"]) }',
  'function change(a) { a["length"]="changed" } BEGIN { change(FUNCTAB) }',
  'function change(a) { delete a } BEGIN { change(FUNCTAB) }',
  'function key() { return "length" } BEGIN { FUNCTAB[key()]=1 }',
]) test(`FUNCTAB rejects ${program}`, async () => {
  const run = invocation([program]);
  assert.equal((await createAwkCommand().execute(run.context)).exitCode, 2);
  assert.equal(run.output().stdout, "");
  assert.ok(run.output().stderr.includes("FUNCTAB") || run.output().stderr.includes("array"), run.output().stderr);
});

test("FUNCTAB names are owned by each command invocation", async () => {
  const command = createAwkCommand();
  for (const [program, stdout] of [
    ['function tenant() {} BEGIN { print ("tenant" in FUNCTAB) }', "1\n"],
    ['BEGIN { print ("tenant" in FUNCTAB) }', "0\n"],
  ]) {
    const run = invocation([program!]);
    assert.equal((await command.execute(run.context)).exitCode, 0);
    assert.deepEqual(run.output(), { stdout, stderr: "" });
  }
});

for (const [options, message] of [
  [{ maxArrayEntries: 2 }, "array entry limit"],
  [{ maxRetainedBytes: 100 }, "retained text limit"],
  [{ maxSteps: 20 }, "limit"],
] satisfies [AwkCommandsOptions, string][]) test(`FUNCTAB materialization enforces ${JSON.stringify(options)}`, async () => {
  const run = invocation([]);
  const retention = new AwkRetention(options.maxRetainedBytes ?? Infinity, run.context.signal);
  const runtime = new AwkRuntime(new AwkParser('BEGIN { print ("length" in FUNCTAB) }').parse(), run.context,
    new Budget(run.context, options), retention, [], []);
  await assert.rejects(async () => await runtime.runSyncOrAsync(), error => error instanceof Error && error.message.includes(message));
  assert.equal(retention.retainedBytes, 0);
});

test("FUNCTAB reuses its accounted table and bounds enumeration", async () => {
  const names = Object.keys(builtinArities);
  const run = invocation([]);
  const retention = new AwkRetention(Infinity, run.context.signal);
  const baseline = new AwkRuntime(new AwkParser('BEGIN {}').parse(), run.context, new Budget(run.context, {}), retention, [], []);
  const startupBytes = retention.retainedBytes;
  await baseline.runSyncOrAsync();
  const capacity = startupBytes + names.reduce((total, name) => total + name.length * 2, 0);
  const bounded = new AwkRetention(capacity, run.context.signal);
  const runtime = new AwkRuntime(new AwkParser('BEGIN { for(i=0;i<50;i++) if (!("length" in FUNCTAB)) exit 1 }').parse(), run.context,
    new Budget(run.context, { maxArrayEntries: names.length + 1, maxSteps: 2000 }), bounded, [], []);
  assert.equal(await runtime.runSyncOrAsync(), 0);
  assert.equal(bounded.retainedBytes, 0);

  const enumeration = new AwkRetention(capacity, run.context.signal);
  const enumerator = new AwkRuntime(new AwkParser('BEGIN { for (name in FUNCTAB) {} }').parse(), run.context,
    new Budget(run.context, {}), enumeration, [], []);
  await assert.rejects(async () => await enumerator.runSyncOrAsync(), /retained text limit/);
  assert.equal(enumeration.retainedBytes, 0);
});
