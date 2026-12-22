import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, type TextProgramOptions } from "safe-bash-io-engine/commands/text-programs/shared";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkRetention } from "./awk-retention.js";
import { AwkParser, builtinArities } from "./awk-syntax.js";
import { createAwkCommand } from "./index.js";

function fixture(program: string, input = "") {
  let stdout = "", stderr = "";
  const controller = new AbortController();
  const args = createCommandArguments([program]);
  const context: CommandContext = {
    command: "awk", args: args.args, argumentValues: args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: controller.signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, controller, stdout: () => stdout, stderr: () => stderr };
}

// Compact GNU awk 5.2.1 results; reference executables are not used by tests.
for (const [name, program, input, expected] of [
  ["live scalars", 'BEGIN { x=7; print SYMTAB["x"]; x=9; print SYMTAB["x"]; SYMTAB["x"]+=2; print x; print ++SYMTAB["x"], x }', "", "7\n9\n11\n12 12\n"],
  ["declared globals and enumeration", 'function f(local) { local=1; print ("local" in SYMTAB) } BEGIN { print ("x" in SYMTAB); SYMTAB["x"]=7; print x; for (key in SYMTAB) if (key=="x") print key, SYMTAB[key]; f() }', "", "1\n7\nx 7\n0\n"],
  ["array values", 'BEGIN { a[1]=7; print isarray(SYMTAB["a"]), typeof(SYMTAB["a"]); SYMTAB["a"][2]=9; print a[2]; delete SYMTAB["a"][1]; print (1 in a) }', "", "1 array\n9\n0\n"],
  ["global scope through function aliases", 'function f(table,x) { x=99; print table["x"]; table["x"]=8; print x } BEGIN { x=7; f(SYMTAB); print x }', "", "7\n99\n8\n"],
  ["suspended subscript builtins", 'function nextkey() { getline; return "NR" } BEGIN { print SYMTAB[nextkey()] }', "a\nb\n", "1\n"],
  ["live builtins", '{ print SYMTAB["NR"], SYMTAB["FNR"], SYMTAB["NF"]; SYMTAB["NF"]=1; print $0 }', "a b\nc d\n", "1 1 2\na\n2 2 2\nc\n"],
  ["special variable writes", 'BEGIN { SYMTAB["FS"]=":"; SYMTAB["OFS"]="|" } { print NF, $2 }', "a:b\n", "2|b\n"],
  ["uninitialized declared values", 'BEGIN { print typeof(SYMTAB["x"]), ("x" in SYMTAB); print x }', "", "unassigned 1\n\n"],
  ["unassigned elements without typing direct variables", 'BEGIN { print typeof(x), typeof(SYMTAB["x"]), typeof(x), typeof(a[1]) }', "", "untyped unassigned untyped untyped\n"],
  ["unassigned elements through function aliases", 'function f(table,x) { print typeof(x), typeof(table["x"]) } BEGIN { f(SYMTAB); print x }', "", "untyped unassigned\n\n"],
  ["unassigned values through assignments and expressions", 'BEGIN { y=SYMTAB["x"]; print typeof(y), typeof(x), typeof(SYMTAB["y"]), typeof(1 ? SYMTAB["x"] : 0) }', "", "unassigned untyped unassigned unassigned\n"],
  ["computed subscripts and explicitly assigned types", 'function key() { return "x" } BEGIN { print typeof(SYMTAB[key()]), typeof(x); x=7; print typeof(x), typeof(SYMTAB["x"]); x=""; print typeof(x), typeof(SYMTAB["x"]) }', "", "unassigned untyped\nnumber number\nstring string\n"],
] as const) test(`SYMTAB exposes ${name}`, async () => {
  const host = fixture(program, input);
  const result = await createAwkCommand().execute(host.context);
  assert.equal(result.exitCode, 0, host.stderr());
  assert.equal(host.stdout(), expected);
  assert.equal(host.stderr(), "");
});

for (const body of [
  'SYMTAB["missing"]=1', 'print SYMTAB["missing"]',
  'x=1; delete SYMTAB["x"]', 'delete SYMTAB',
  'split("a b", SYMTAB)', 'x=1; asort(SYMTAB)',
  'SYMTAB=1',
]) test(`SYMTAB rejects ${body}`, async () => {
  const host = fixture(`BEGIN { ${body} }`);
  const result = await createAwkCommand().execute(host.context);
  assert.equal(result.exitCode, 2);
  assert.ok(host.stderr().includes("SYMTAB"), host.stderr());
});

function runtime(program: string, limits: TextProgramOptions = {}) {
  const host = fixture(program);
  const retention = new AwkRetention(limits.maxRetainedBytes ?? Infinity, host.controller.signal);
  const budget = new Budget(host.context, limits);
  const instance = new AwkRuntime(new AwkParser(program, builtinArities).parse(), host.context, budget, retention, [], []);
  return { ...host, retention, budget, instance };
}

for (const maxArrayEntries of [20, 21]) test(`SYMTAB default variables respect entry limit ${maxArrayEntries}`, async () => {
  // 17 default scalars, ENVIRON, ARGV, ARGC and the ARGV[0] entry.
  const host = runtime('BEGIN { print length(SYMTAB) }', { maxArrayEntries });
  if (maxArrayEntries === 20) {
    await assert.rejects(async () => await host.instance.runSyncOrAsync(), /array entry limit exceeded/);
  } else {
    assert.equal(await host.instance.runSyncOrAsync(), 0);
    assert.equal(host.stdout(), "20\n");
  }
  assert.equal(host.retention.retainedBytes, 0);
});

for (const [limits, message] of [
  [{ maxArrayEntries: 4 }, "array entry limit exceeded"],
  [{ maxSteps: 15 }, "step limit exceeded"],
  [{ maxRetainedBytes: 64 }, "retained text limit exceeded"],
] satisfies [TextProgramOptions, string][]) test(`SYMTAB traversal honors ${message} and releases ownership`, async () => {
  const host = runtime('BEGIN { x=1; for (key in SYMTAB) count++ }', limits);
  await assert.rejects(async () => await host.instance.runSyncOrAsync(), error => error instanceof Error && error.message.includes(message));
  assert.equal(host.retention.retainedBytes, 0);
});

test("SYMTAB reads do not retain replaced scalar values or leak between invocations", async () => {
  for (let invocation = 0; invocation < 2; invocation++) {
    const host = runtime('BEGIN { x="a sufficiently long value"; print SYMTAB["x"]; x="short"; print SYMTAB["x"]; for (i=0;i<100;i++) x=SYMTAB["x"]; print x }', { maxRetainedBytes: 160 });
    assert.equal(await host.instance.runSyncOrAsync(), 0);
    assert.equal(host.stdout(), "a sufficiently long value\nshort\nshort\n");
    assert.equal(host.retention.retainedBytes, 0);
  }
});

for (const mode of ["success", "rejection", "cancellation"] as const) test(`SYMTAB iteration retains keys during suspension and releases on ${mode}`, async () => {
  const host = runtime('BEGIN { x=1; for (key in SYMTAB) { print key; fflush(); break } }');
  let start!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const pending = new Promise<void>(resolve => { resume = resolve; });
  const baseline = host.retention.retainedBytes;
  const failure = new Error("iteration stopped");
  host.context.stdout.write = async () => {
    // Default global names alone occupy over 70 bytes, independent of values.
    assert.ok(host.retention.retainedBytes > baseline + 70);
    start();
    await pending;
    if (mode === "rejection") throw failure;
  };
  const execution = Promise.resolve(host.instance.runSyncOrAsync());
  const settled = mode === "success" ? execution.then(code => assert.equal(code, 0))
    : assert.rejects(execution, error => error === failure);
  await started;
  if (mode === "cancellation") host.controller.abort(failure);
  resume();
  await settled;
  assert.equal(host.retention.retainedBytes, 0);
});
