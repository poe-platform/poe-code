import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { BytePattern } from "./text/regex.js";
import { encodeByteText } from "./text/byte-text.js";

for (const [source, input, offsets] of [
  ["(a)", "aa", [0, 1, 0, 1]],
  ["(a+)", "zaaa", [1, 4, 1, 4]],
  ["(a|b)(a)", "ba", [0, 2, 0, 1, 1, 2]],
  ["a(a)", "aa", [0, 2, 1, 2]],
  ["(é)", "xé", [1, 3, 1, 3]],
] as const) test(`sed exposes capture byte offsets: ${source}`, async () => {
  const budget = new Budget({ signal: new AbortController().signal, env: { LANG: "C.UTF-8" } } as unknown as CommandContext, {});
  const pattern = new BytePattern(encodeByteText(source), true, false, "sed");
  await pattern.prepare(budget);
  for (const match of [await pattern.tryFindSync(encodeByteText(input), budget), await pattern.find(encodeByteText(input), budget)]) {
    assert.ok(match);
    assert.deepEqual(match.captureOffsets, offsets);
  }
});

for (const [dialect, subgroup, offsets] of [
  ["awk", "b", [0, 3, 2, 3, 1, 2]],
  ["sed", undefined, [0, 3, 2, 3, undefined, undefined]],
] as const) test(`${dialect} repeated inner capture reporting`, async () => {
  const budget = new Budget({ signal: new AbortController().signal, env: {} } as unknown as CommandContext, {});
  const pattern = new BytePattern("(a(b)?)+", true, false, dialect);
  await pattern.prepare(budget);
  const match = await pattern.find("aba", budget);
  assert.deepEqual(match?.groups, ["aba", "a", subgroup]);
  assert.deepEqual(Array.from(match!.captureOffsets!), offsets);
});

test("sed backreferences cannot reuse a capture from an earlier iteration", async () => {
  const budget = new Budget({ signal: new AbortController().signal, env: {} } as unknown as CommandContext, {});
  const pattern = new BytePattern(String.raw`^((a)?b)+\2$`, true, false, "sed");
  assert.equal(await pattern.find("abba", budget), undefined);
  assert.deepEqual((await pattern.find("aba", budget))?.groups, ["aba", "ab", "a"]);
});
