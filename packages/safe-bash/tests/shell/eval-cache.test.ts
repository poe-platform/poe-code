import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { getOrParseEvalUnit } from "../../src/shell/runtime.js";
import { ShellLimitError, ShellSyntaxError } from "../../src/shell/types.js";

for (const command of ["eval", "source"]) {
  test(`disposed shells leave a bounded aggregate of dense ${command} syntax`, async () => {
    const entries = new Map<string, NonNullable<ReturnType<typeof getOrParseEvalUnit>>>();
    for (let batch = 0; batch < 2; batch++) {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs });
      try {
        for (let index = 0; index < 32; index++) {
          const source = `if ((0)); then : ${"x ".repeat(900)}; fi; dense_${command}=${batch * 32 + index}`;
          if (command === "source") await writeFuseFile(fs, "/cached", new TextEncoder().encode(source));
          const result = await shell.exec(command === "source" ? "source /cached" : `eval '${source}'`);
          assert.equal(result.exitCode, 0, result.stderr);
          const entry = getOrParseEvalUnit(source, false, new ParseBudget());
          assert.ok(entry);
          entries.set(source, entry);
        }
      } finally { await shell.dispose(); }
    }
    let retainedUnits = 0;
    let hits = 0;
    // Probe newest first so misses cannot evict entries we have yet to inspect.
    for (const [source, entry] of [...entries].reverse()) {
      if (getOrParseEvalUnit(source, false, new ParseBudget()) === entry) {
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
    return { source, entry: getOrParseEvalUnit(source, false, new ParseBudget()) };
  });
  for (const { source, entry } of entries) {
    assert.ok(entry);
    assert.equal(getOrParseEvalUnit(source, false, new ParseBudget()), entry);
  }
  getOrParseEvalUnit("small_cache=overflow", false, new ParseBudget());
  assert.notEqual(getOrParseEvalUnit(entries[0]!.source, false, new ParseBudget()), entries[0]!.entry);
});

test("an oversized unit is parsed and charged without displacing reusable units", () => {
  const small = getOrParseEvalUnit("small_cache=preserved", false, new ParseBudget());
  const source = `: ${"x ".repeat(44_000)}`;
  const budget = new ParseBudget();
  const entry = getOrParseEvalUnit(source, false, budget);
  assert.ok(entry);
  assert.ok(entry.unitsCharged > 131_072);
  assert.equal(budget.admittedUnits, entry.unitsCharged);
  const nextBudget = new ParseBudget(entry.unitsCharged);
  const next = getOrParseEvalUnit(source, false, nextBudget);
  assert.notEqual(next, entry);
  assert.equal(nextBudget.admittedUnits, entry.unitsCharged);
  assert.equal(getOrParseEvalUnit("small_cache=preserved", false, new ParseBudget()), small);
});

test("large cache hits preserve parsing charges and enforce the caller's allowance", () => {
  const source = "cached_charge='value'".padEnd(4097);
  const budget = new ParseBudget();
  budget.admit(7);
  const entry = getOrParseEvalUnit(source, false, budget);
  assert.ok(entry);
  assert.equal(budget.admittedUnits, entry.unitsCharged + 7);
  const hitBudget = new ParseBudget(entry.unitsCharged);
  assert.equal(getOrParseEvalUnit(source, false, hitBudget), entry);
  assert.equal(hitBudget.admittedUnits, entry.unitsCharged);
  assert.throws(() => getOrParseEvalUnit(source, false, new ParseBudget(entry.unitsCharged - 1)),
    (error: unknown) => error instanceof ShellLimitError && error.limit === "maxParseUnits");
});

test("cache keys preserve locale and extglob syntax distinctions", () => {
  const source = "cached_locale=$'\\u00e9'".padEnd(4097);
  const unicode = getOrParseEvalUnit(source, false, new ParseBudget());
  const bytes = getOrParseEvalUnit(source, true, new ParseBudget());
  assert.ok(unicode);
  assert.ok(bytes);
  assert.notDeepEqual(unicode.script, bytes.script);
  assert.equal(getOrParseEvalUnit(source, false, new ParseBudget()), unicode);
  assert.equal(getOrParseEvalUnit(source, true, new ParseBudget()), bytes);
  const pattern = ": @(cached|pattern)".padEnd(4097);
  const extended = getOrParseEvalUnit(pattern, false, new ParseBudget(), true);
  assert.ok(extended);
  assert.throws(() => getOrParseEvalUnit(pattern, false, new ParseBudget()), ShellSyntaxError);
  assert.equal(getOrParseEvalUnit(pattern, false, new ParseBudget(), true), extended);
});

test("retained source bytes bound sparse units independently of syntax charges", () => {
  const sources = Array.from({ length: 12 }, (_, index) => `sparse_cache=${index}`.padEnd(65_536));
  const entries = sources.map(source => getOrParseEvalUnit(source, false, new ParseBudget()));
  let hits = 0;
  for (let index = sources.length - 1; index >= 0; index--) {
    if (getOrParseEvalUnit(sources[index]!, false, new ParseBudget()) === entries[index]) hits++;
  }
  assert.ok(hits > 0, "larger units should benefit from reuse");
  assert.ok(hits * 65_536 * 2 <= 1_048_576, `retained ${hits} large source strings`);
});

test("a source exceeding the byte bound does not displace reusable units", () => {
  const small = getOrParseEvalUnit("byte_cache=preserved", false, new ParseBudget());
  const source = "byte_cache=oversized".padEnd(524_289);
  const budget = new ParseBudget();
  const entry = getOrParseEvalUnit(source, false, budget);
  const nextBudget = new ParseBudget(entry.unitsCharged);
  assert.notEqual(getOrParseEvalUnit(source, false, nextBudget), entry);
  assert.equal(nextBudget.admittedUnits, budget.admittedUnits);
  assert.equal(getOrParseEvalUnit("byte_cache=preserved", false, new ParseBudget()), small);
});

test("large cached units still validate syntax depth and cancellation", () => {
  const source = "{ { : large_cached_depth; }; }".padEnd(4097);
  const entry = getOrParseEvalUnit(source, false, new ParseBudget(undefined, undefined, undefined, 32));
  assert.equal(getOrParseEvalUnit(source, false, new ParseBudget(undefined, undefined, undefined, 32)), entry);
  assert.throws(() => getOrParseEvalUnit(source, false, new ParseBudget(undefined, undefined, undefined, 1)), ShellSyntaxError);
  const reason = new Error("cancelled cached unit");
  assert.throws(() => getOrParseEvalUnit(source, false, new ParseBudget(undefined, AbortSignal.abort(reason), undefined, 32)),
    error => error === reason);
});
