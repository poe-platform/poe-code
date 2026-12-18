import assert from "node:assert/strict";
import { test } from "node:test";
import { expandBraces } from "../../src/shell/brace-expansion.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { ValueScope } from "../../src/shell/value-state.js";
import { setup } from "./helpers.js";

for (const repetitions of [2000, 4000]) {
  test(`brace alternatives with ${repetitions} literal commas fit an 8 MiB budget`, async context => {
    const { shell } = setup({ limits: { maxExpansionBytes: 8 * 1024 * 1024 } });
    context.after(() => shell.dispose());
    const suffix = ",x".repeat(repetitions);
    for (const argumentsText of [`a${suffix} b${suffix}`, `{a,b}${suffix}`]) {
      const result = await shell.exec('set -- ' + argumentsText + '; args "$#" "${#1}" "${#2}"');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, JSON.stringify(["2", String(suffix.length + 1), String(suffix.length + 1)]));
    }
  });
}

for (const literal of [",x", "{x}"]) {
  test(`brace reservation growth is linear for literal ${literal} suffixes`, async context => {
    let reserved = 0;
    const reserveBytes = ValueScope.prototype.reserveBytes;
    context.mock.method(ValueScope.prototype, "reserveBytes", function (this: ValueScope, bytes: number) {
      reserved += bytes;
      reserveBytes.call(this, bytes);
    });
    let previous = 0;
    for (const repetitions of [250, 500, 1000]) {
      reserved = 0;
      const budget = new Budget({ ...defaultLimits, maxExpansionBytes: 256 * 1024 * 1024, maxParseUnits: 100000 });
      const suffix = literal.repeat(repetitions);
      const word = { offset: 0, parts: [{ kind: "text" as const, value: `{a,b}${suffix}`, quoted: false }] };
      const output: string[] = [];
      try {
        for await (const expanded of expandBraces(word, budget, budget.signal)) {
          assert.equal(expanded.parts.length, 1);
          const part = expanded.parts[0]!;
          assert.equal(part.kind, "text");
          if (part.kind === "text") output.push(part.value);
        }
        assert.deepEqual(output, [`a${suffix}`, `b${suffix}`]);
        assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
        if (previous) assert.ok(reserved <= previous * 2.1, `reservation growth: ${previous} -> ${reserved}`);
        previous = reserved;
      } finally { budget.close(); budget.values.close(); }
    }
  });
}

test("oversized brace products fail before yielding and release reservations", async () => {
  const budget = new Budget({ ...defaultLimits, maxExpansionBytes: 8192, maxExpansionFields: 100000 });
  try {
    const word = { offset: 0, parts: [{ kind: "text" as const, value: "{a,b}".repeat(14), quoted: false }] };
    await assert.rejects(expandBraces(word, budget, budget.signal).next(),
      error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
    assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
  } finally { budget.close(); budget.values.close(); }
});
