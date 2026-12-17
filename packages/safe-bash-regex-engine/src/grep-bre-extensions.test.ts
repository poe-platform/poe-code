import assert from "node:assert/strict";
import { test } from "node:test";
import { RegexExecutor } from "./execution/portable.js";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";

// GNU grep 3.11, LC_ALL=C: recorded leftmost-longest byte spans.
for (const [pattern, input, expected] of [
  [String.raw`\bfoo\b`, "_foo_ foo!", [[6, 9]]],
  [String.raw`\Bfoo\B`, "_foo_ foo!", [[1, 4]]],
  [String.raw`\<foo\>`, "_foo_ foo!", [[6, 9]]],
  [String.raw`^\w\+$`, "ab_1", [[0, 4]]],
  [String.raw`^\w\+$`, "a-b", []],
  [String.raw`\W\+`, "a ._", [[1, 3]]],
  [String.raw`\s\+`, "a \tb", [[1, 3]]],
  [String.raw`\S\+`, " a.b ", [[1, 4]]],
  ["\\`foo\\'", "foo", [[0, 3]]],
  ["\\`foo\\'", "xfoo", []],
  ["*a", "x*a", [[1, 3]]],
  ["^*a", "*a", [[0, 2]]],
  ["^*a", "x*a", []],
  ["a^b", "a^b", [[0, 3]]],
  ["a$b", "a$b", [[0, 3]]],
  ["a$$", "a$", [[0, 2]]],
  [String.raw`\(\*a\)`, "*a", [[0, 2]]],
  [String.raw`[\b^$*]\+`, "^$*", [[0, 3]]],
  [String.raw`\b*a`, "a*a", [[1, 3]]],
  [String.raw`\(^*a$\)\|^b$`, "*a", [[0, 2]]],
  [String.raw`\(^*a$\)\|^b$`, "b", [[0, 1]]],
  [String.raw`\(^*a$\)\|^b$`, "xb", []],
  [String.raw`\(a\)\1`, "aa ab", [[0, 2]]],
  ["[a-c]*", "abc", [[0, 3], [3, 3]]],
] as const) test(`grep BRE extensions ${pattern} / ${input}`, async t => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  t.after(() => executor.dispose());
  const session = executor.open(new AbortController().signal);
  t.after(() => session.close());
  for (const all of [true, false]) {
    const descriptor = {
      kind: "grep" as const, patterns: [pattern], fixed: false, extended: false,
      insensitive: false, whole: false, word: false,
    };
    const rows = [{ bytes: new TextEncoder().encode(input), all, terminated: true }];
    const matches = [(all ? expected : expected.slice(0, 1)).map(([start, end]) => ({ start, end }))];
    assert.deepEqual(await session.run(descriptor, rows), matches);
    assert.deepEqual(await session.runSync(descriptor, rows), matches);
  }
});

test("GNU BRE translation retains work and allocation limits", async t => {
  for (const limits of [{ maxWork: 100 }, { maxAllocationUnits: 100 }]) {
    const executor = new RegexExecutor(createBoundedRegexProvider(limits));
    t.after(() => executor.dispose());
    const session = executor.open(new AbortController().signal);
    t.after(() => session.close());
    await assert.rejects(session.run({
      kind: "grep", patterns: [String.raw`\b\w\+\b`], fixed: false, extended: false,
      insensitive: false, whole: false, word: false,
    }, [{ bytes: new TextEncoder().encode("word ".repeat(100)), all: true, terminated: true }]), /limit/);
  }
});
