import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { BytePattern, Pattern, substitute, trySubstituteSync } from "./text/regex.js";

const cases = [
  ["alpha", "alpha alpha", "ULulE", "ULulE ULulE"],
  ["alpha", "alpha alpha", "ULulE&", "ULulEalpha ULulEalpha"],
  ["a", "a", "\\f\\v\\a", "\f\v\x07"],
  ["a", "a", "&\\f&\\v&\\a", "a\fa\va\x07"],
  ["a", "a", "\\U\\f\\v\\a", "\f\v\x07"],
  ["a", "a", "\\\\f\\\\v\\\\a", "\\f\\v\\a"],
  ["\\f", "a\fb", "-", "a-b"],
  ["[\\v]", "a\vb", "-", "a-b"],
  ["(hello) (world)", "hello world", "\\U\\1 \\E\\2", "HELLO world"],
  ["(HELLO) (WORLD)", "HELLO WORLD", "\\L\\1 \\E\\2", "hello WORLD"],
  ["(hello) (world)", "hello world", "\\u\\1 \\u\\2", "Hello World"],
  ["(HELLO) (WORLD)", "HELLO WORLD", "\\l\\1 \\l\\2", "hELLO wORLD"],
  ["a", "aa", "\\Uhello\\L WORLD\\E!", "HELLO world!HELLO world!"],
  ["(a*)b", "b ab", "\\u\\1x", "X Ax"],
  ["(a*)b", "b ab", "\\u\\1\\Ex", "x Ax"],
  ["a", "aa", "\\u&z", "AzAz"],
  ["a", "a", "\\L\\uHELLO", "Hello"],
  ["a", "a", "\\\\U", "\\U"],
  ["a", "a", "\\u🦊abc", "🦊abc"],
  ["a", "a", "\\Ué", "É"],
] as const;
for (const run of [substitute, trySubstituteSync]) {
  for (const [source, input, replacement, expected] of cases) test(`${run.name}: ${replacement} on ${input}`, async () => {
    const budget = new Budget({ signal: new AbortController().signal } as CommandContext, {});
    const pattern = new Pattern(source, true, false, "sed");
    await pattern.prepare(budget);
    assert.equal((await run(input, pattern, replacement, budget, true)).text, expected);
  });
}

// Recorded GNU sed 4.9 outputs for C.UTF-8 and C replacement pieces.
for (const run of [substitute, trySubstituteSync]) {
  for (const [input, replacement, utf8, byte] of [
    ["a\0b", "\\U&", "A\0b", "A\0B"],
    ["A\0B", "\\L&", "a\0B", "a\0b"],
    ["a\0b", "\\U&-tail", "A\0b-TAIL", "A\0B-TAIL"],
    ["A\0B", "\\L\\1-TAIL", "a\0B-tail", "a\0b-tail"],
    ["a\0b", "\\U\\1\\1", "A\0bA\0b", "A\0BA\0B"],
    ["\0ab", "\\u&tail", "\0abtail", "\0abtail"],
    ["abc", "\\U&-tail", "ABC-TAIL", "ABC-TAIL"],
    ["ABC", "\\L\\1-TAIL", "abc-tail", "abc-tail"],
  ] as const) {
    for (const [locale, expected] of [["C.UTF-8", utf8], ["C", byte]] as const) {
      test(`${run.name}: NUL case conversion ${locale} ${JSON.stringify([input, replacement])}`, async () => {
        const env: Record<string, string> = { LC_ALL: locale };
        const budget = new Budget({ signal: new AbortController().signal, env } as CommandContext, {});
        const pattern = new BytePattern("(.*)", true, false, "sed");
        await pattern.prepare(budget);
        assert.equal((await run(input, pattern, replacement, budget, false)).text, expected);
      });
    }
  }
}

test("NUL conversion suffixes retain output and work limits and cancellation", async (t) => {
  const controller = new AbortController();
  const env: Record<string, string> = { LC_ALL: "C.UTF-8" };
  const context = { signal: controller.signal, env } as CommandContext;
  const pattern = new BytePattern("(.*)", true, false, "sed");
  const budget = new Budget(context, {});
  await pattern.prepare(budget);
  const input = "a\0" + "b".repeat(2048);
  await assert.rejects(substitute(input, pattern, "\\U&tail", new Budget(context, { maxBufferBytes: input.length }), false), /buffer limit/);
  // Match once to allow enough steps for matching but not for copying the suffix twice.
  await substitute(input, pattern, "&", budget, false);
  await assert.rejects(substitute(input, pattern, "\\U&", new Budget(context, { maxSteps: budget.stepsUsed + 1024 }), false), /step limit/);
  let checkpoints = 0;
  t.mock.method(budget, "checkpointSync", () => {
    if (++checkpoints === 2) controller.abort(new Error("cancel NUL suffix"));
    controller.signal.throwIfAborted();
  });
  await assert.rejects(substitute(input, pattern, "\\U&", budget, false), /cancel NUL suffix/);
});

for (const run of [substitute, trySubstituteSync]) test(`${run.name}: conversion respects output and work limits`, async () => {
  const context = { signal: new AbortController().signal } as CommandContext;
  const pattern = new Pattern("a", true, false, "sed");
  const budget = new Budget(context, { maxBufferBytes: 3 });
  await pattern.prepare(budget);
  assert.equal((await run("a", pattern, "\\Uabc", budget, false)).text, "ABC");
  await assert.rejects(async () => run("a", pattern, "\\Uabcd", new Budget(context, { maxBufferBytes: 3 }), false), /buffer limit/);
  await assert.rejects(async () => run("a", pattern, "\\U".repeat(1000), new Budget(context, { maxSteps: 100 }), false), /step limit/);
  const controller = new AbortController();
  controller.abort(new Error("cancel conversion"));
  await assert.rejects(async () => run("a", pattern, "\\U&", new Budget({ signal: controller.signal } as CommandContext, {}), false), /cancel conversion/);
});
