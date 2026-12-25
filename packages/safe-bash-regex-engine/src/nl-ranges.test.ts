import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { BytePattern } from "./text/regex.js";

for (const locale of ["C", "C.UTF-8"]) {
  for (const [source, expected] of [
    ["[z-a]", undefined], ["[z-aa]", "a"], ["[^z-a]", "a"],
    ["[z-a]*", ""], ["[a-z]", "a"], ["a[z-a]b", undefined],
  ] as const) test(`nl range ${source} in ${locale}`, async () => {
    const pattern = new BytePattern(source, false, false, "nl");
    const env: Record<string, string> = { LC_ALL: locale };
    const budget = new Budget({ env, signal: new AbortController().signal } as CommandContext, {});
    assert.equal((await pattern.find("ab", budget))?.groups[0], expected);
    assert.equal((await pattern.tryFindSync("ab", budget))?.groups[0], expected);
  });
}

for (const dialect of ["sed", "awk", "jq", "rust", "yq"] as const) {
  test(`${dialect} still rejects reversed ranges`, () => {
    assert.throws(() => new BytePattern("[z-a]", true, false, dialect), /range|error parsing pattern/u);
  });
}

test("nl retains malformed bracket refusal and pattern limits", () => {
  assert.throws(() => new BytePattern("[z-a", false, false, "nl"), /unterminated bracket/u);
  assert.throws(() => new BytePattern("[[:unknown:]]", false, false, "nl"), /character class/u);
  assert.throws(() => new BytePattern("[z-a]", false, false, "nl", "", { maxPatternInstructions: 1 }), /program limit/u);
});
