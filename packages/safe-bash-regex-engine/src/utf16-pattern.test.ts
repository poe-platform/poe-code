import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { Pattern } from "./text/regex.js";

// Recorded unflagged JavaScript RegExp selections. jq retains scalar matching.
for (const [source, input, utf16, scalar] of [
  ["^..$", "🐱", "🐱", undefined],
  ["^.$", "🐱", undefined, "🐱"],
  ["^.{2}$", "🐱", "🐱", undefined],
  ["^🐱$", "🐱", "🐱", "🐱"],
  ["^[🐱]{2}$", "🐱", "🐱", undefined],
  ["^([^x])([^x])$", "🐱", "🐱", undefined],
  ["(?<=.).$", "🐱", "\udc31", undefined],
  ["\udc31$", "🐱", "\udc31", undefined],
  ["^(..)\\1$", "🐱🐱", "🐱🐱", undefined],
  ["draft", "draft.svg", "draft", "draft"]
] as const) {
  for (const [dialect, expected] of [["jq-utf16", utf16], ["jq", scalar]] as const) {
    test(`${dialect} character units: ${source}`, async () => {
      const budget = new Budget({ signal: new AbortController().signal } as CommandContext, { maxSteps: 10_000 });
      assert.equal((await new Pattern(source, true, false, dialect).find(input, budget))?.groups[0], expected);
    });
  }
}

test("UTF-16 matching retains the work budget", async () => {
  const budget = new Budget({ signal: new AbortController().signal } as CommandContext, { maxSteps: 100 });
  await assert.rejects(new Pattern("(.*)+x$", true, false, "jq-utf16").find("🐱".repeat(80), budget), /limit/);
});
