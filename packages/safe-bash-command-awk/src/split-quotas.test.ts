import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkRetention } from "./awk-retention.js";
import { AwkParser, builtinArities } from "./awk-syntax.js";
import { createAwkCommand, type AwkLimits } from "./index.js";

function fixture(source = "BEGIN {}") {
  const args = createCommandArguments([source]);
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "awk", args: args.args, argumentValues: args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, stdout: () => stdout, stderr: () => stderr };
}

for (const [limits, message] of [
  [{ maxArrayEntries: 3, maxRetainedBytes: 128 }, "array entry limit exceeded"],
  [{ maxArrayEntries: 4, maxRetainedBytes: 35 }, "retained text limit exceeded"],
] satisfies [AwkLimits, string][]) test(`split separators reject ${message} on every invocation`, async () => {
  const command = createAwkCommand(limits);
  for (let invocation = 0; invocation < 2; invocation++) {
    const host = fixture('BEGIN { split("x,y", a, ",", s) }');
    assert.equal((await command.execute(host.context)).exitCode, 2);
    assert.ok(host.stderr().includes(message), host.stderr());
    assert.equal(host.stdout(), "");
  }
});

for (const [source, expectedEntries, expectedBytes, maxArrayEntries = 4, maxRetainedBytes = 36] of [
  ['split("x,y", a, ",", s)', 4, 36],
  ['s[1]="x"; s[2]="y"; s[3]="z"; split("x,y", a, ",", s)', 4, 36],
  ['s[1][1]="x"; s[2]="y"; split("x,y", a, ",", s)', 4, 36],
  ['split("x,y", a, ",", s); split("x,y", a, ",", s)', 4, 36],
  ['split("x,y", a, ",", s); delete s[1]; b[1]=","', 4, 36],
  ['split("x,y", a, ",", s); delete a; delete s', 1, 30],
  ['split("x,y", a, ",", s); split("", a, ",", s)', 1, 30],
  ['split("x,y", a, ",", s); split("xy", a, ",", s)', 2, 33],
  ['split("x,y", a, /,+/, s)', 4, 36],
  ['split("abc", a, "", s)', 6, 38, 6, 38],
  ['split("abc", a, "", s); split("abc", a, "", s)', 6, 38, 6, 38],
  ['split("abc", a, "", s); delete a; delete s', 1, 30, 6, 38],
] as const) test(`split maintains entry and text ownership: ${source}`, async () => {
  const host = fixture();
  const limits = { maxArrayEntries, maxRetainedBytes };
  const retention = new AwkRetention(limits.maxRetainedBytes);
  const runtime = new AwkRuntime(new AwkParser("BEGIN {}", builtinArities).parse(), host.context,
    new Budget(host.context, limits), retention, [], []);
  assert.equal(runtime["entries"], 1);
  assert.equal(retention.retainedBytes, 30);
  try {
    const program = new AwkParser(`BEGIN { ${source} }`, builtinArities).parse();
    for (const statement of program.begin) await runtime["execute"](statement);
    assert.equal(runtime["entries"], expectedEntries);
    assert.equal(retention.retainedBytes, expectedBytes);
    assert.equal([...runtime["arrays"].values()].reduce((bytes, allocation) => bytes + allocation.bytes, 0), expectedBytes - 26);
  } finally {
    assert.equal(await runtime.runSyncOrAsync(), 0);
    assert.equal(runtime["entries"], 0);
    assert.equal(retention.retainedBytes, 0);
  }
});

for (const [source, limits] of [
  ['split("x,y", a, ",", s)', { maxArrayEntries: 3, maxRetainedBytes: 128 }],
  ['split("x,y", a, ",", s)', { maxArrayEntries: 4, maxRetainedBytes: 35 }],
  ['split("abc", a, "", s)', { maxArrayEntries: 5, maxRetainedBytes: 128 }],
  ['split("abc", a, "", s)', { maxArrayEntries: 6, maxRetainedBytes: 37 }],
] as const) {
  test(`split admits both arrays before publishing with ${JSON.stringify(limits)}`, async () => {
    const host = fixture();
    const retention = new AwkRetention(limits.maxRetainedBytes);
    const runtime = new AwkRuntime(new AwkParser("BEGIN {}", builtinArities).parse(), host.context,
      new Budget(host.context, limits), retention, [], []);
    try {
      const program = new AwkParser(`BEGIN { ${source} }`, builtinArities).parse();
      await assert.rejects(async () => {
        for (const statement of program.begin) await runtime["execute"](statement);
      }, /limit exceeded/);
      assert.equal(runtime["array"]("a").entries.size, 0);
      assert.equal(runtime["array"]("s").entries.size, 0);
      assert.equal(runtime["entries"], 1);
      assert.equal(retention.retainedBytes, 30);
    } finally {
      await runtime.runSyncOrAsync();
      assert.equal(retention.retainedBytes, 0);
    }
  });
}

test("split replaces separators at the entry limit and preserves output across invocations", async () => {
  const command = createAwkCommand({ maxArrayEntries: 4, maxRetainedBytes: 128 });
  for (let invocation = 0; invocation < 2; invocation++) {
    const host = fixture('BEGIN { s[1]="x"; s[2]="y"; s[3]="z"; print split("x,y", a, ",", s), a[1], a[2], s[1]; delete a; delete s; b[1]="ok"; print b[1] }');
    assert.equal((await command.execute(host.context)).exitCode, 0, host.stderr());
    assert.equal(host.stdout(), "2 x y ,\nok\n");
    assert.equal(host.stderr(), "");
  }
});

for (const [limits, message] of [
  [{ maxFields: 1 }, "field count limit exceeded"],
  [{ maxSteps: 4 }, "step limit exceeded"],
  [{ maxBufferBytes: 16 }, "text buffer limit exceeded"],
] satisfies [AwkLimits, string][]) test(`split preserves ${message}`, async () => {
  const host = fixture('BEGIN { split("xxxxxxxxxxxxxxxxx,y", a, ",", s) }');
  assert.equal((await createAwkCommand(limits).execute(host.context)).exitCode, 2);
  assert.ok(host.stderr().includes(message), host.stderr());
  assert.equal(host.stdout(), "");
});
