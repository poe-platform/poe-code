import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { BytePattern, substitute, trySubstituteSync } from "./text/regex.js";

// Recorded GNU sed 4.9 byte output in LC_ALL=C; no native process is needed.
for (const run of [substitute, trySubstituteSync]) {
  for (const [input, replacement, expected] of [
    ["80615a", "\\U&", "ff415a"],
    ["80615a", "\\L&", "ff617a"],
    ["c3a9615a", "\\U&", "ffff415a"],
    ["c3a9615a", "\\L&", "ffff617a"],
    ["c3a9615a", "\\u&", "ffa9615a"],
    ["c3a9615a", "\\l&", "ffa9615a"],
    ["c3a9615a", "&", "c3a9615a"],
    ["c3a9615a", "\\E&", "c3a9615a"],
    ["c3a9615a", "\\u&\\E&", "ffa9615ac3a9615a"],
    ["c3a9615a", "\\U\\1\\E\\1", "ffff415ac3a9615a"],
    ["610080625a", "\\U&", "4100ff425a"],
    ["0080615a", "\\u&", "0080615a"],
  ] as const) {
    test(`${run.name}: C-locale ${replacement} on ${input}`, async () => {
      const env: Record<string, string> = { LC_ALL: "C" };
      const budget = new Budget({ env, signal: new AbortController().signal } as CommandContext, {});
      const pattern = new BytePattern("(.*)", true, false, "sed");
      await pattern.prepare(budget);
      const result = await run(Buffer.from(input, "hex").toString("latin1"), pattern, replacement, budget, false);
      assert.equal(Buffer.from(result.text, "latin1").toString("hex"), expected);
      assert.equal(result.count, 1);
    });
  }
}
