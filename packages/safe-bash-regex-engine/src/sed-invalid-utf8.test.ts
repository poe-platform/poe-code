import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { BytePattern, substitute } from "./text/regex.js";

// Recorded GNU sed 4.9 s/./X/g; malformed bytes are not UTF-8 characters.
for (const middle of ["ff", "c3", "80", "eda080", "c3a9", "f09f9880", "efbfbd", "ee8080", "00"]) {
  for (const locale of ["C.UTF-8", "C", "POSIX"]) {
    test(`sed dot preserves byte boundaries: ${locale} ${middle}`, async () => {
      const input = Buffer.from(`61${middle}62`, "hex").toString("latin1");
      const invalid = ["ff", "c3", "80", "eda080"].includes(middle);
      const unicode = locale === "C.UTF-8";
      const env: Record<string, string> = { LC_ALL: locale };
      const budget = new Budget({ env, signal: new AbortController().signal } as CommandContext, {});
      const dot = new BytePattern(".");
      const expected = unicode ? invalid ? `58${middle}58` : "585858" : "58".repeat(input.length);
      assert.equal(Buffer.from((await substitute(input, dot, "X", budget, true)).text, "latin1").toString("hex"), expected);
      for (const source of ["a(.)b", "a.*b", "^.$"]) {
        const pattern = new BytePattern(source);
        const subject = source === "^.$" ? input.slice(1, -1) : input;
        const matches = source === "a.*b" ? !(unicode && invalid)
          : unicode ? !invalid : middle.length === 2;
        await pattern.prepare(budget);
        assert.equal(Boolean(await pattern.find(subject, budget)), matches, source);
        assert.equal(Boolean(await pattern.tryFindSync(subject, budget)), matches, source);
        if (pattern.canFindSync()) {
          assert.equal(pattern.findSyncFastInto(subject, budget, 0, new Int32Array((pattern.groupCount + 1) * 2)), matches, source);
        }
      }
    });
  }
}
