import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkRetention } from "./awk-retention.js";
import { AwkParser, builtinArities } from "./awk-syntax.js";
import { createAwkCommand, type AwkLimits } from "./index.js";

function fixture(program: string) {
  const args = createCommandArguments([program]);
  const controller = new AbortController();
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "awk", args: args.args, argumentValues: args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, controller, stdout: () => stdout, stderr: () => stderr };
}

for (const [name, program, expected] of [
  ["builtin function", 'BEGIN { a[length(++x)] = 1; print x }', "1\n"],
  ...([
    ["assignment", 'a[key()]=7; print a[1], calls', "7 1\n"],
    ["read", 'a[1]=7; print a[key()], calls', "7 1\n"],
    ["compound assignment", 'a[1]=7; a[key()]+=2; print a[1], calls', "9 1\n"],
    ["postfix increment", 'a[1]=7; print a[key()]++, a[1], calls', "7 8 1\n"],
    ["prefix increment", 'a[1]=7; print ++a[key()], a[1], calls', "8 8 1\n"],
    ["delete", 'a[1]=7; delete a[key()]; print length(a), calls', "0 1\n"],
    ["membership", 'a[1]=7; print (key() in a), calls', "1 1\n"],
    ["tuple membership", 'a[1,2]=7; print ((key(),key()) in a), calls', "1 2\n"],
    ["multiple subscripts", 'a[key(),key()]=7; print a[1,2], calls', "7 2\n"],
    ["nested arrays", 'a[1][1]=7; print a[1][key()], calls', "7 1\n"],
  ] as const).map(([name, body, expected]) => [name, `function key() { return ++calls } BEGIN { ${body} }`, expected]),
  ["local parameters", 'function key(value, local) { local=++calls; print value, local; return value local } BEGIN { value="global"; local="kept"; a[key("k")]=7; print a["k1"], calls, value, local }', "k 1\n7 1 global kept\n"],
] as const) test(`array subscripts evaluate once: ${name}`, async () => {
  const host = fixture(program);
  const result = await createAwkCommand().execute(host.context);
  assert.equal(result.exitCode, 0, host.stderr());
  assert.equal(host.stdout(), expected);
  assert.equal(host.stderr(), "");
});

for (const mode of ["success", "rejection", "cancellation"] as const) {
  test(`suspended array subscript has one continuation on ${mode}`, async () => {
    const program = 'function key(local) { local="held"; print local; return local } BEGIN { a[key()]=1 }';
    const host = fixture(program);
    let start!: () => void, resume!: () => void, reject!: (error: Error) => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const pending = new Promise<void>((resolve, fail) => { resume = resolve; reject = fail; });
    const failure = new Error("subscript stopped");
    let calls = 0, live = 0, peak = 0;
    host.context.stdout.write = async () => {
      calls++;
      peak = Math.max(peak, ++live);
      start();
      try { await pending; } finally { live--; }
    };
    const retention = new AwkRetention(4096, host.controller.signal);
    const runtime = new AwkRuntime(new AwkParser(program, builtinArities).parse(), host.context,
      new Budget(host.context, {}), retention, [], []);
    const execution = Promise.resolve(runtime.runSyncOrAsync());
    const settled = mode === "success" ? execution.then(code => assert.equal(code, 0))
      : assert.rejects(execution, error => error === failure);
    await started;
    await setImmediate();
    if (mode === "rejection") reject(failure);
    else {
      if (mode === "cancellation") host.controller.abort(failure);
      resume();
    }
    await settled;
    assert.equal(calls, 1);
    assert.equal(peak, 1);
    assert.equal(live, 0);
    assert.equal(retention.retainedBytes, 0);
  });
}

for (const [body, limits, message] of [
  ['while (1) {}', { maxSteps: 100 }, "step limit exceeded"],
  ['return key()', { maxRecursionDepth: 3 }, "function recursion limit exceeded"],
  ['b[1]=1; b[2]=2; return "key"', { maxArrayEntries: 3 }, "array entry limit exceeded"],
  ['return sprintf("%1000s", "key")', { maxRetainedBytes: 512 }, "retained text limit exceeded"],
  ['return sprintf("%100s", "key")', { maxBufferBytes: 64 }, "text buffer limit exceeded"],
] satisfies [string, AwkLimits, string][]) test(`array subscripts preserve ${message}`, async () => {
  const host = fixture(`function key() { ${body} } BEGIN { a[key()]=1 }`);
  const result = await createAwkCommand(limits).execute(host.context);
  assert.equal(result.exitCode, 2);
  assert.ok(host.stderr().includes(message), host.stderr());
});
