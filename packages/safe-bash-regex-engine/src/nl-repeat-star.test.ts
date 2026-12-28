import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { BytePattern } from "./text/regex.js";

for (const locale of ["C", "C.UTF-8"]) {
  for (const source of ["a**", "a***", "\\(a\\)**"]) {
    test(`nl accepts repeated BRE stars ${source} in ${locale}`, async () => {
      const pattern = new BytePattern(source, false, false, "nl");
      const env: Record<string, string> = { LC_ALL: locale };
      const budget = new Budget({ env, signal: new AbortController().signal } as CommandContext, {});
      for (const [input, expected] of [["aa", "aa"], ["b", ""], ["", ""]] as const) {
        assert.equal((await pattern.find(input, budget))?.groups[0], expected);
        assert.equal((await pattern.tryFindSync(input, budget))?.groups[0], expected);
      }
    });
  }
}
