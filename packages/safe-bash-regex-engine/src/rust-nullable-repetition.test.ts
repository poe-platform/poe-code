import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor } from "./execution/portable.js";
import { Pattern } from "./text/regex.js";
import { Budget } from "./text/budget.js";

// Recorded with Rust regex 1.12.3. An unvisited lazy capture is undefined.
for (const [source, input, end, groups] of [
  ["(a*)*", "aaa", 3, ["aaa", "aaa"]],
  ["(a?)*", "aaa", 3, ["aaa", "a"]],
  ["((a?)*)", "aaa", 3, ["aaa", "aaa", "a"]],
  ["(a|)*", "aaa", 3, ["aaa", "a"]],
  ["(|a)*", "aaa", 0, ["", ""]],
  ["(?:|a)*", "aaa", 0, [""]],
  ["(a*)*", "", 0, ["", ""]],
  ["(a?)*?", "aaa", 0, ["", undefined]],
  ["a|aa", "aa", 1, ["a"]],
  // Additional repetition forms checked against Rust regex 1.13.2.
  ["(a*)+", "aaa", 3, ["aaa", "aaa"]],
  ["(a?)+", "aaa", 3, ["aaa", "a"]],
  ["(|a)+", "aaa", 0, ["", ""]],
  ["(a*){2,}", "aaa", 3, ["aaa", ""]],
  ["(a?){2,}", "aaa", 3, ["aaa", "a"]],
  ["(|a){2,}", "aaa", 0, ["", ""]],
  ["(a*)+?", "aaa", 3, ["aaa", "aaa"]],
  ["(a?)+?", "aaa", 1, ["a", "a"]],
  ["(a?){2,}?", "aaa", 2, ["aa", "a"]],
  ["(|a)*b", "aaab", 4, ["aaab", "a"]],
  ["(a?)*?b", "aaab", 4, ["aaab", "a"]],
  ["(|a)*a", "aaa", 1, ["a", ""]],
  ["(a?){2,3}", "a", 1, ["a", ""]],
  ["(a?){2}", "a", 1, ["a", ""]],
  ["((|a)*)*", "aaa", 0, ["", "", ""]],
  ["(a?)*", "", 0, ["", ""]],
  ["(|a)+", "", 0, ["", ""]],
  ["(a?){2,}", "", 0, ["", ""]],
  ["(?:a{0}){999999999,}", "aaa", 0, [""]],
  ["(😀?)*", "😀😀", 4, ["😀😀", "😀"]],
] as const) {
  test(`Rust nullable repetition: ${source} on ${JSON.stringify(input)}`, async () => {
    const pattern = new Pattern(source, true, false, "rust-regex");
    const match = await pattern.find(input, { maxBufferBytes: 65536, step() {}, checkpoint() {} });
    assert.ok(match);
    assert.deepEqual({ start: match.start, end: match.end, groups: match.groups }, { start: 0, end, groups });
  });
}

test("bounded rg keeps the prioritized empty alternative", async t => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  const session = executor.open(new AbortController().signal);
  t.after(async () => { await session.close(); await executor.close(); });
  for (const [source, input, all, expected] of [
    ["(?:|a)*", "aaa", false, [{ start: 0, end: 0 }]],
    ["(?:|😀)*", "😀😀", true, [{ start: 0, end: 0 }, { start: 4, end: 4 }, { start: 8, end: 8 }]],
    ["(😀?)*", "😀😀", true, [{ start: 0, end: 8 }]],
  ] as const) {
    assert.deepEqual(await session.run({
      kind: "rg", patterns: [source], fixed: false, case: "sensitive", whole: false, word: false, nullData: false,
    }, [{ bytes: new TextEncoder().encode(input), all, terminated: true }]), [expected]);
  }
});

test("nested empty Rust repetitions terminate even when the suffix cannot match", async () => {
  const budget = new Budget({ signal: new AbortController().signal } as CommandContext, { maxSteps: 1000, maxBufferBytes: 65536 });
  const pattern = new Pattern("(?:(?:|a)*)*b", true, false, "rust-regex");
  assert.equal(await pattern.find("aaaa", budget), undefined);
});
