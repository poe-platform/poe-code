import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { getOrParseSingleEvalUnit } from "../../src/shell/runtime.js";
import { ShellLimitError, ShellSyntaxError } from "../../src/shell/types.js";

for (const command of ["eval", "source"]) {
  test(`disposed shells leave a bounded aggregate of dense ${command} syntax`, async () => {
    const entries = new Map<string, NonNullable<ReturnType<typeof getOrParseSingleEvalUnit>>>();
    for (let batch = 0; batch < 2; batch++) {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs });
      try {
        for (let index = 0; index < 32; index++) {
          const source = `if ((0)); then : ${"x ".repeat(900)}; fi; dense_${command}=${batch * 32 + index}`;
          if (command === "source") await writeFuseFile(fs, "/cached", new TextEncoder().encode(source));
          const result = await shell.exec(command === "source" ? "source /cached" : `eval '${source}'`);
          assert.equal(result.exitCode, 0, result.stderr);
          const entry = getOrParseSingleEvalUnit(source, false, new ParseBudget());
          assert.ok(entry);
          entries.set(source, entry);
        }
      } finally { await shell.dispose(); }
    }
    let retainedUnits = 0;
    let hits = 0;
    // Probe newest first so misses cannot evict entries we have yet to inspect.
    for (const [source, entry] of [...entries].reverse()) {
      if (getOrParseSingleEvalUnit(source, false, new ParseBudget()) === entry) {
        retainedUnits += entry.unitsCharged;
        hits++;
      }
    }
    assert.ok(hits >= 32, "a working set of 32 dense scripts still benefits from reuse");
    assert.ok(retainedUnits <= 131_072, `retained ${retainedUnits} parsing units`);
  });
}

test("the cache reuses 512 small units and evicts the oldest at capacity", () => {
  const entries = Array.from({ length: 512 }, (_, index) => {
    const source = `small_cache=${index}`;
    return { source, entry: getOrParseSingleEvalUnit(source, false, new ParseBudget()) };
  });
  for (const { source, entry } of entries) {
    assert.ok(entry);
    assert.equal(getOrParseSingleEvalUnit(source, false, new ParseBudget()), entry);
  }
  getOrParseSingleEvalUnit("small_cache=overflow", false, new ParseBudget());
  assert.notEqual(getOrParseSingleEvalUnit(entries[0]!.source, false, new ParseBudget()), entries[0]!.entry);
});

test("an oversized unit is parsed and charged without displacing reusable units", () => {
  const small = getOrParseSingleEvalUnit("small_cache=preserved", false, new ParseBudget());
  const source = `: ${"x ".repeat(44_000)}`;
  const budget = new ParseBudget();
  const entry = getOrParseSingleEvalUnit(source, false, budget);
  assert.ok(entry);
  assert.ok(entry.unitsCharged > 131_072);
  assert.equal(budget.admittedUnits, entry.unitsCharged);
  const nextBudget = new ParseBudget(entry.unitsCharged);
  const next = getOrParseSingleEvalUnit(source, false, nextBudget);
  assert.notEqual(next, entry);
  assert.equal(nextBudget.admittedUnits, entry.unitsCharged);
  assert.equal(getOrParseSingleEvalUnit("small_cache=preserved", false, new ParseBudget()), small);
});

test("hits preserve parsing charges and enforce the caller's allowance", () => {
  const source = "cached_charge='value'";
  const budget = new ParseBudget();
  budget.admit(7);
  const entry = getOrParseSingleEvalUnit(source, false, budget);
  assert.ok(entry);
  assert.equal(budget.admittedUnits, entry.unitsCharged + 7);
  const hitBudget = new ParseBudget(entry.unitsCharged);
  assert.equal(getOrParseSingleEvalUnit(source, false, hitBudget), entry);
  assert.equal(hitBudget.admittedUnits, entry.unitsCharged);
  assert.throws(() => getOrParseSingleEvalUnit(source, false, new ParseBudget(entry.unitsCharged - 1)),
    (error: unknown) => error instanceof ShellLimitError && error.limit === "maxParseUnits");
});

test("cache keys preserve locale and extglob syntax distinctions", () => {
  const source = "cached_locale=$'\\u00e9'";
  const unicode = getOrParseSingleEvalUnit(source, false, new ParseBudget());
  const bytes = getOrParseSingleEvalUnit(source, true, new ParseBudget());
  assert.ok(unicode);
  assert.ok(bytes);
  assert.notDeepEqual(unicode.script, bytes.script);
  assert.equal(getOrParseSingleEvalUnit(source, false, new ParseBudget()), unicode);
  assert.equal(getOrParseSingleEvalUnit(source, true, new ParseBudget()), bytes);
  const pattern = ": @(cached|pattern)";
  const extended = getOrParseSingleEvalUnit(pattern, false, new ParseBudget(), true);
  assert.ok(extended);
  assert.throws(() => getOrParseSingleEvalUnit(pattern, false, new ParseBudget()), ShellSyntaxError);
  assert.equal(getOrParseSingleEvalUnit(pattern, false, new ParseBudget(), true), extended);
});
