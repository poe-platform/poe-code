import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkRetention } from "./awk-retention.js";
import { AwkParser, builtinArities } from "./awk-syntax.js";
import { createAwkCommand, type AwkLimits } from "./index.js";
import { BytePattern } from "safe-bash-regex-engine/text/regex";
import { text } from "./awk-values.js";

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

for (const locale of ["C", "C.UTF-8"]) {
  test(`literal regex split admits one bounded scan in ${locale}`, async () => {
    const host = fixture();
    host.context.env.LC_ALL = locale;
    const value = "a,".repeat(512);
    const budget = new Budget(host.context, { maxSteps: value.length + 4 });
    const runtime = new AwkRuntime(new AwkParser("BEGIN {}", builtinArities).parse(), host.context,
      budget, new AwkRetention(Infinity), [], []);
    const fields = await runtime["split"](value, new BytePattern(",", true, false, "awk"));
    assert.equal(fields.length, 513);
    assert.equal(text(fields[0]!), "a");
    assert.equal(text(fields.at(-1)!), "");
  });
}

for (const [pattern, value, expected] of [
  [",", ",a,,b,", ["", "a", "", "b", ""]],
  [String.raw`\|`, "|a||", ["", "a", "", ""]],
  [String.raw`\.`, ".a..", ["", "a", "", ""]],
  [String.raw`\t`, "\ta\t\t", ["", "a", "", ""]],
  [" ", " a  b ", ["", "a", "", "b", ""]],
  ["", "abc", ["abc"]],
  ["^,", ",a,b,", ["", "a,b,"]],
  [",$", ",a,b,", [",a,b", ""]],
  [",+", ",a,,b,", ["", "a", "b", ""]],
  [",", "", []],
] as const) test(`regex split preserves /${pattern}/ boundaries`, async () => {
  const host = fixture();
  const runtime = new AwkRuntime(new AwkParser("BEGIN {}", builtinArities).parse(), host.context,
    new Budget(host.context, {}), new AwkRetention(Infinity), [], []);
  const seps = new Map();
  const fields = await runtime["split"](value, new BytePattern(pattern, true, false, "awk"), false, seps);
  assert.deepEqual(fields.map(field => text(field)), expected);
  assert.equal(seps.size, Math.max(0, expected.length - 1));
});

test("literal regex split preserves pattern quotas and cancellation", async () => {
  for (const limits of [{ maxPatternSource: 1 }, { maxPatternInstructions: 1 }, { maxFields: 1 }]) {
    const host = fixture();
    const runtime = new AwkRuntime(new AwkParser("BEGIN {}", builtinArities).parse(), host.context,
      new Budget(host.context, limits), new AwkRetention(Infinity), [], []);
    await assert.rejects(runtime["split"]("a,b", new BytePattern(String.raw`\,`, true, false, "awk")), /limit exceeded/);
  }
  const host = fixture();
  const budget = new Budget(host.context, {});
  const runtime = new AwkRuntime(new AwkParser("BEGIN {}", builtinArities).parse(), host.context,
    budget, new AwkRetention(Infinity), [], []);
  const reason = new Error("cancel split");
  let checkpoints = 0;
  budget.checkpointSync = () => { if (++checkpoints === 2) throw reason; return undefined; };
  await assert.rejects(runtime["split"]("a,".repeat(512), new BytePattern(",", true, false, "awk")), error => error === reason);
});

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
  ['split("x,y", a, /,/, s)', 4, 36],
  ['split("x,y", a, /,/, s); split("", a, /,/, s)', 1, 30],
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
  ['split("x,y", a, /,/, s)', { maxArrayEntries: 3, maxRetainedBytes: 128 }],
  ['split("x,y", a, /,/, s)', { maxArrayEntries: 4, maxRetainedBytes: 35 }],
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

for (const locale of ["C", "C.UTF-8"]) test(`regex split preserves byte and case rules in ${locale}`, async () => {
  const host = fixture();
  host.context.env.LC_ALL = locale;
  const runtime = new AwkRuntime(new AwkParser("BEGIN {}", builtinArities).parse(), host.context,
    new Budget(host.context, {}), new AwkRetention(Infinity), [], []);
  const encoded = (value: string) => Buffer.from(value).toString("latin1");
  const decode = (value: string) => Buffer.from(value, "latin1").toString();
  for (const [value, pattern, ignoreCase, expected] of [
    ["東京,é,,🙂,", ",", false, ["東京", "é", "", "🙂", ""]],
    ["aébé", "é", false, ["a", "b", ""]],
    ["aXbx", "x", true, ["a", "b", ""]],
  ] as const) {
    const fields = await runtime["split"](encoded(value), new BytePattern(encoded(pattern), true, ignoreCase, "awk"));
    assert.deepEqual(fields.map(field => decode(text(field))), expected);
  }
});
