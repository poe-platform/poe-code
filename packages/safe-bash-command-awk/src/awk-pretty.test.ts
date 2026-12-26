import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { prettyAwk } from "./awk-pretty.js";
import { AwkRetention } from "./awk-retention.js";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkParser, builtinArities } from "./awk-syntax.js";
import { createAwkCommand } from "./index.js";

function fixture() {
  const controller = new AbortController();
  const chunks: string[] = [];
  const context: CommandContext = {
    command: "awk", args: [], argumentValues: createCommandArguments([]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write(chunk) { chunks.push(new TextDecoder().decode(chunk)); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  };
  return { context, controller, chunks };
}

// AWK juxtaposition binds less tightly than arithmetic and more tightly than ?:.
for (const [expression, expected] of [
  ['"a" "b"', "ab\n"],
  ['"a" concat "b"', "aXb\n"],
  ['(1 + 2) (3 * 4)', "312\n"],
  ['(1 ? "a" : "b") (0 ? "c" : "d")', "ad\n"],
  ['("a" "b") == "ab" ? "yes" "!" : "no"', "yes!\n"],
  ['1 + 2 * 3', "7\n"],
]) test(`pretty printing preserves ${expression}`, async () => {
  const original = new AwkParser(`BEGIN { concat="X"; print ${expression} }`, builtinArities).parse();
  const host = fixture();
  const pretty = prettyAwk(original, new Budget(host.context, {}));
  const replay = new AwkParser(pretty, builtinArities).parse();
  for (const program of [original, replay]) {
    host.chunks.length = 0;
    const runtime = new AwkRuntime(program, host.context, new Budget(host.context, {}),
      new AwkRetention(Infinity, host.context.signal), [], []);
    assert.equal(await runtime.runSyncOrAsync(), 0);
    assert.equal(host.chunks.join(""), expected);
  }
});

test("--pretty-print writes concatenation that the command can replay", async () => {
  const host = fixture();
  const args = createCommandArguments(['--pretty-print=/program.awk', 'BEGIN { concat="X"; print "a" "b" }']);
  assert.deepEqual(await createAwkCommand().execute({ ...host.context, args: args.args, argumentValues: args }), { exitCode: 0 });
  const pretty = new TextDecoder().decode(await readFuseFile(host.context.fs, "/program.awk"));
  assert.ok(pretty.includes('print ("a" "b")'));
  const replay = createCommandArguments([pretty]);
  host.chunks.length = 0;
  assert.deepEqual(await createAwkCommand().execute({ ...host.context, args: replay.args, argumentValues: replay }), { exitCode: 0 });
  assert.equal(host.chunks.join(""), "ab\n");
});

for (const [source, expected] of [
  ["/a/", "alpha\nbeta two\n"],
  ["NF > 1", "beta two\n"],
  ["NR == 1, NR == 2", "alpha\nbeta two\n"],
  ['/a/ { print NR, $0 }', "1 alpha\n2 beta two\n"],
  ['BEGIN { print "start" }\n/a/\nNF > 1 { print $2 }\nEND { print "end" }',
    "start\nalpha\nbeta two\ntwo\nend\n"],
] as const) test(`--pretty-print round-trips record rules: ${source}`, async () => {
  const host = fixture();
  try {
    for (const [args, output] of [
      [["--pretty-print=/program.awk", source], ""],
      [[source], expected],
      [["-f", "/program.awk"], expected],
    ] as const) {
      host.chunks.length = 0;
      const values = createCommandArguments([...args]);
      assert.deepEqual(await createAwkCommand().execute({
        ...host.context, args: values.args, argumentValues: values,
        stdin: toByteSource("alpha\nbeta two\nz\n"),
      }), { exitCode: 0 });
      assert.equal(host.chunks.join(""), output);
    }
  } finally { await host.context.fs.destroy(); }
});

for (const [source, expected] of [
  ['BEGIN { print "a" "b" }', 'BEGIN {\n\tprint ("a" "b")\n}\n\n'],
  ["/a/", "/a/ {\n\tprint \n}\n\n"],
] as const) test(`pretty printing honors the exact output buffer and step boundaries: ${source}`, () => {
  const { context } = fixture();
  const program = new AwkParser(source, builtinArities).parse();
  const budget = new Budget(context, { maxBufferBytes: expected.length });
  assert.equal(prettyAwk(program, budget), expected);
  assert.throws(() => prettyAwk(program, new Budget(context, { maxBufferBytes: expected.length - 1 })),
    { message: "text buffer limit exceeded" });
  assert.equal(prettyAwk(program, new Budget(context, { maxSteps: budget.stepsUsed })), expected);
  assert.throws(() => prettyAwk(program, new Budget(context, { maxSteps: budget.stepsUsed - 1 })),
    { message: "execution step limit exceeded" });
});

test("pretty printing checks cancellation while emitting concatenation", () => {
  const { context, controller } = fixture();
  const program = new AwkParser('BEGIN { print "a" "b" }', builtinArities).parse();
  const budget = new Budget(context, {});
  const step = budget.step.bind(budget);
  const reason = new Error("cancel pretty printing");
  budget.step = count => {
    if (budget.stepsUsed > 15) controller.abort(reason);
    step(count);
  };
  assert.throws(() => prettyAwk(program, budget), error => error === reason);
});

test("pretty printing work scales linearly with program size", () => {
  const { context } = fixture();
  const samples = [8, 16, 32].map(count => {
    const program = new AwkParser(`BEGIN { ${'print "a" "b";'.repeat(count)} }`, builtinArities).parse();
    const budget = new Budget(context, {});
    const output = prettyAwk(program, budget);
    return { length: output.length, steps: budget.stepsUsed };
  });
  assert.equal(samples[2]!.length - samples[1]!.length, 2 * (samples[1]!.length - samples[0]!.length));
  assert.equal(samples[2]!.steps - samples[1]!.steps, 2 * (samples[1]!.steps - samples[0]!.steps));
});
