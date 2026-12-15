import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { BytePattern, Pattern } from "./text/regex.js";

for (const [source, input, expected] of [
  ["::", "first::", "::"],
  ["[,:]+", "first,:", undefined],
  ["[,:]+", "first,:next", ",:"],
  ["a|ab", "firsta", undefined],
  ["a|ab", "firstab", "ab"],
  ["a.*z|::", "a::", undefined],
  ["END$", "firstEND", undefined],
  ["^ab", "ab", "ab"],
  ["a\\y", "a", undefined],
  ["a\\y", "a!", "a"],
] as const) test(`partial ERE ${source} on ${input}`, async () => {
  const budget = new Budget({ signal: new AbortController().signal } as CommandContext, {});
  const pattern = new Pattern(source, true, false, "awk");
  assert.equal((await pattern.find(input, budget, 0, 0, false))?.groups[0], expected);
  assert.ok(await pattern.find(input, budget));
});

test("partial Unicode byte matching waits for a complete character", async () => {
  const budget = new Budget({ env: {}, signal: new AbortController().signal } as CommandContext, {});
  const pattern = new BytePattern("a.+", true, false, "awk");
  assert.equal(await pattern.find("a\xc3", budget, 0, 0, false), undefined);
  assert.equal(await pattern.find("a\xc3\xa9", budget, 0, 0, false), undefined);
  const bounded = new BytePattern("a.", true, false, "awk");
  assert.equal(await bounded.find("a\xc3", budget, 0, 0, false), undefined);
  assert.equal((await bounded.find("a\xc3\xa9", budget, 0, 0, false))?.end, 3);
});
