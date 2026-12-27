import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { BytePattern, Pattern, substitute } from "./text/regex.js";
import { encodeByteText } from "./text/byte-text.js";

const context = (): CommandContext => ({ signal: new AbortController().signal, env: {} }) as CommandContext;

for (const source of [" *, *", "( *, *)", "[ ]*(,|;)[ ]*", "((a?)*)b"]) {
  test(`impossible starts avoid state expansion for ${source}`, async () => {
    const pattern = new Pattern(source, true, false, "awk");
    await pattern.prepare(new Budget(context(), {}));
    const short = new Budget(context(), {});
    const long = new Budget(context(), {});
    assert.equal(await pattern.find("x".repeat(256), short), undefined);
    assert.equal(await pattern.find("x".repeat(512), long), undefined);
    assert.ok(long.stepsUsed - short.stepsUsed <= 256 * 4,
      `${long.stepsUsed - short.stepsUsed} extra steps for 256 more impossible starts`);
  });
}

for (const dialect of ["awk", "sed"] as const) {
  for (const source of [" *, *", "( *, *)", " *(,|;)[ ]*", "(a|aa)(a?)", "(|a|aa)(a*)", "((a?)*)b", "a*|b", "(a*)\\1,b", "(^a|b)$", "a\\y|b", "[é ]*, *", "[😀]*[,;]", "[^x]*,", "(a|A)*b"]) {
    test(`${dialect} initial candidates preserve ${source}`, async () => {
      for (const ignoreCase of [false, true]) {
        const pattern = new Pattern(source, true, ignoreCase, dialect);
        await pattern.prepare(new Budget(context(), {}));
        for (const input of ["", "x", "word , next", "zzaa", "xxab", "aaa,b", "é ,x", "😀😀;x", "AAAb"]) {
          for (const from of [0, input.length, input.length + 1]) {
            for (const final of [true, false]) {
              const expected = await pattern.find(input, new Budget(context(), { maxSteps: 100_000 }), from, from, final);
              assert.deepEqual(await pattern.find(input, new Budget(context(), {}), from, from, final), expected);
            }
          }
          assert.deepEqual(await substitute(input, pattern, "<&>", new Budget(context(), {}), true, 1, dialect),
            await substitute(input, pattern, "<&>", new Budget(context(), { maxSteps: 100_000 }), true, 1, dialect));
        }
      }
    });
  }
}

for (const [source, input, steps, buffer] of [
  [" *, *", "abc , def", 45, 632],
  ["( *, *)", "abc , def", 299, 1188],
  ["(a|aa)(a?)", "zzaa", 354, 1796],
  ["a*|b", "zzb", 9, 568],
  ["[é ]*, *", "é ,x", 32, 664],
  ["(a*)\\1,b", "aaa,b", 410, 1024],
] as const) test(`finite limits retain exact thresholds for ${source}`, async () => {
  const pattern = new Pattern(source, true, false, "sed");
  await pattern.prepare(new Budget(context(), {}));
  const expected = await pattern.find(input, new Budget(context(), {}));
  const budget = new Budget(context(), { maxSteps: steps });
  assert.deepEqual(await pattern.find(input, budget), expected);
  assert.equal(budget.stepsUsed, steps);
  await assert.rejects(pattern.find(input, new Budget(context(), { maxSteps: steps - 1 })), /step limit exceeded/);
  assert.deepEqual(await pattern.find(input, new Budget(context(), { maxBufferBytes: buffer })), expected);
  await assert.rejects(pattern.find(input, new Budget(context(), { maxBufferBytes: buffer - 1 })), /buffer limit exceeded/);
});

test("byte initial candidates retain UTF-8 offsets and empty replacements", async () => {
  for (const source of ["(é|😀)*[,;]", "( *, *)", "(é|😀)*"]) {
    const pattern = new BytePattern(encodeByteText(source), true, false, "awk");
    await pattern.prepare(new Budget(context(), {}));
    const input = encodeByteText("x😀é , 😀😀;z");
    for (let from = 0; from <= input.length; from++) {
      assert.deepEqual(await pattern.find(input, new Budget(context(), {}), from),
        await pattern.find(input, new Budget(context(), { maxSteps: 100_000 }), from));
    }
    assert.deepEqual(await substitute(input, pattern, "<&>", new Budget(context(), {}), true, 1, "awk"),
      await substitute(input, pattern, "<&>", new Budget(context(), { maxSteps: 100_000 }), true, 1, "awk"));
  }
});

test("initial candidate scans observe cancellation and permit reuse", async t => {
  const pattern = new Pattern("( *, *)", true, false, "awk");
  await pattern.prepare(new Budget(context(), {}));
  const controller = new AbortController();
  const budget = new Budget({ ...context(), signal: controller.signal }, {});
  let checkpoints = 0;
  const checkpoint = budget.checkpointSync.bind(budget);
  t.mock.method(budget, "checkpointSync", () => {
    if (++checkpoints === 2) controller.abort(new Error("cancelled"));
    return checkpoint();
  });
  await assert.rejects(pattern.find("x".repeat(4096), budget), /cancelled/);
  assert.equal(checkpoints, 2);
  assert.deepEqual((await pattern.find("x , y", new Budget(context(), {})))?.groups, [" , ", " , "]);
});

test("cancelled initial closure discovery leaves the pattern reusable", async t => {
  const pattern = new Pattern("()".repeat(40) + " *, *", true, false, "awk");
  await pattern.prepare(new Budget(context(), {}));
  const controller = new AbortController();
  const budget = new Budget({ ...context(), signal: controller.signal }, {});
  let checkpoints = 0;
  const checkpoint = budget.checkpointSync.bind(budget);
  t.mock.method(budget, "checkpointSync", () => {
    if (++checkpoints === 2) controller.abort(new Error("cancelled discovery"));
    return checkpoint();
  });
  await assert.rejects(pattern.find("x , y", budget), /cancelled discovery/);
  assert.equal(checkpoints, 2);
  assert.equal(budget.stepsUsed, 64);
  const expected = await pattern.find("x , y", new Budget(context(), { maxSteps: 100_000 }));
  assert.equal(expected?.groups.length, 41);
  assert.deepEqual(await pattern.find("x , y", new Budget(context(), {})), expected);
  assert.deepEqual(await pattern.find("x , y", new Budget(context(), {})), expected);
});
