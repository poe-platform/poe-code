import assert from "node:assert/strict";
import { test } from "node:test";
import { RegexExecutor } from "./execution/portable.js";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";

// Recorded GNU grep 3.11, C locale: leftmost-longest matching byte spans.
for (const [pattern, input, expected] of [
  [String.raw`\(a\)\1`, "aa ab", [[0, 2]]],
  [String.raw`\(a\)\1`, "ab", []],
  [String.raw`\(a\|aa\)\1`, "aaaa", [[0, 4]]],
  [String.raw`\(a\)\?b\1`, "b aba", [[2, 5]]],
  [String.raw`\(\)\1a`, "a", [[0, 1]]],
  [String.raw`\(a\(b\)\)\2\1`, "abbab", [[0, 5]]],
  [String.raw`\(a\)\10`, "aa0", [[0, 3]]],
  [String.raw`[[.a.]]\(b\)\1`, "abb", [[0, 3]]],
  [String.raw`[[=a=]]\(b\)\1`, "abb", [[0, 3]]],
  [String.raw`[[.a.]-[.c.]]*`, "abc", [[0, 3], [3, 3]]],
  [String.raw`\(a\)b`, "ab", [[0, 2]]],
] as const) test(`bounded grep BRE ${pattern} / ${input}`, async t => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  t.after(() => executor.dispose());
  const session = executor.open(new AbortController().signal);
  t.after(() => session.close());
  for (const all of [true, false]) {
    assert.deepEqual(await session.run({
      kind: "grep", patterns: [pattern], fixed: false, extended: false,
      insensitive: false, whole: false, word: false,
    }, [{ bytes: new TextEncoder().encode(input), all, terminated: true }]),
    [(all ? expected : expected.slice(0, 1)).map(([start, end]) => ({ start, end }))]);
  }
});

for (const pattern of [String.raw`\1\(a\)`, String.raw`\(a\1\)`, String.raw`\(a\)\2`]) {
  test(`bounded grep rejects invalid BRE reference ${pattern}`, async t => {
    const executor = new RegexExecutor(createBoundedRegexProvider());
    t.after(() => executor.dispose());
    const session = executor.open(new AbortController().signal);
    t.after(() => session.close());
    await assert.rejects(session.run({
      kind: "grep", patterns: [pattern], fixed: false, extended: false,
      insensitive: false, whole: false, word: false,
    }, []), /backreference/);
  });
}

test("BRE backreferences retain provider work limits", async t => {
  const executor = new RegexExecutor(createBoundedRegexProvider({ maxWork: 2000 }));
  t.after(() => executor.dispose());
  const session = executor.open(new AbortController().signal);
  t.after(() => session.close());
  await assert.rejects(session.run({
    kind: "grep", patterns: [String.raw`\(a*\)b\1`], fixed: false, extended: false,
    insensitive: false, whole: false, word: false,
  }, [{ bytes: new TextEncoder().encode("a".repeat(100)), all: true, terminated: true }]), /work/);
});
