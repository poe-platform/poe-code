import assert from "node:assert/strict";
import { test } from "node:test";
import { RegexExecutor } from "./execution/portable.js";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import type { GrepDescriptor } from "./execution/protocol.js";

for (const [pattern, input, insensitive, word, expected] of [
  ["é", "É é À", true, false, [[0, 2], [3, 5]]],
  ["[é]", "😀é", false, false, [[4, 6]]],
  ["[À-Ö]", "àéöø", true, false, [[0, 2], [2, 4], [4, 6]]],
  ["[[:alpha:]]+", "é😀az", false, false, [[0, 2], [6, 8]]],
  ["a", "éa aé a", false, true, [[8, 9]]],
  ["\\ba\\b", "éa aé a", false, false, [[8, 9]]],
  ["σ", "Σ σ ς", true, false, [[0, 2], [3, 5], [6, 8]]],
  ["[K]", "KKk", true, false, [[0, 3], [3, 4], [4, 5]]],
  ["(é)\\1", "Éé", true, false, [[0, 4]]],
  ["k", "KKk", true, false, [[0, 3], [3, 4], [4, 5]]],
  ["[𐐨]", "𐐀𐐨", true, false, [[0, 4], [4, 8]]],
  ["[[:space:]]", "a\u2003b\u00a0", false, false, [[1, 4]]],
  ["[[:punct:]]", "é😀!", false, false, [[2, 6], [6, 7]]],
  ["[[:digit:]]", "1١", false, false, [[0, 1]]],
  ["[^é]", "éÀ", false, false, [[2, 4]]],
] as const) test(`bounded grep UTF-8 locale: ${pattern}`, async t => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  t.after(() => executor.dispose());
  const session = executor.open(new AbortController().signal);
  t.after(() => session.close());
  const descriptor: GrepDescriptor = {
    kind: "grep", patterns: [Buffer.from(pattern).toString("latin1")], fixed: false,
    extended: true, insensitive, whole: false, word, unicode: true,
  };
  for (const all of [true, false, true]) {
    assert.deepEqual(await session.run(descriptor, [{ bytes: Buffer.from(input), all, terminated: true }]),
      [(all ? expected : expected.slice(0, 1)).map(([start, end]) => ({ start, end }))]);
  }
});

test("UTF-8 grep retains provider work limits", async t => {
  const executor = new RegexExecutor(createBoundedRegexProvider({ maxWork: 100 }));
  t.after(() => executor.dispose());
  const session = executor.open(new AbortController().signal);
  t.after(() => session.close());
  await assert.rejects(session.run({
    kind: "grep", patterns: ["[[:alpha:]]+"], extended: true, fixed: false,
    insensitive: false, word: false, whole: false, unicode: true,
  }, [{ bytes: Buffer.from("é".repeat(100)), all: true, terminated: true }]), /work/);
});

for (const limit of [{ maxInputBytes: 1 }, { maxPatternBytes: 1 }, { maxStates: 1 }, { maxAllocationUnits: 1 }, { maxMatchesPerLine: 1 }]) {
  test(`UTF-8 grep retains ${Object.keys(limit)[0]}`, async t => {
    const executor = new RegexExecutor(createBoundedRegexProvider(limit));
    t.after(() => executor.dispose());
    const session = executor.open(new AbortController().signal);
    t.after(() => session.close());
    await assert.rejects(session.run({
      kind: "grep", patterns: ["[[:alpha:]]"], extended: true, fixed: false,
      insensitive: false, word: false, whole: false, unicode: true,
    }, [{ bytes: Buffer.from("éé"), all: true, terminated: true }]), /limit/);
  });
}

test("grep caches keep C and UTF-8 character classes separate", async t => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  t.after(() => executor.dispose());
  const session = executor.open(new AbortController().signal);
  t.after(() => session.close());
  for (const unicode of [true, false, true, false]) {
    assert.deepEqual(await session.run({
      kind: "grep", patterns: ["[[:alpha:]]"], extended: true, fixed: false,
      insensitive: false, word: false, whole: false, unicode,
    }, [{ bytes: Buffer.from("é"), all: true, terminated: true }]), [unicode ? [{ start: 0, end: 2 }] : []]);
  }
});
