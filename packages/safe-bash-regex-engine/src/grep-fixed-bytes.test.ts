import assert from "node:assert/strict";
import { test } from "node:test";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor } from "./execution/portable.js";

for (const pattern of ["\0", "\xff", "\xc3", "\xc3\xa9", "a", "\xff".repeat(5000)]) {
  test(`fixed grep accepts byte patterns (${pattern.length} bytes, first ${pattern.charCodeAt(0)})`, async t => {
    const executor = new RegexExecutor(createBoundedRegexProvider());
    t.after(() => executor.dispose());
    const session = executor.open(new AbortController().signal);
    t.after(() => session.close());
    const descriptor = { kind: "grep", patterns: [pattern], fixed: true, extended: false,
      insensitive: false, whole: false, word: false } as const;
    assert.deepEqual(await session.run(descriptor, [
      { bytes: Buffer.from("x" + pattern + "y", "latin1"), all: true, terminated: true },
      { bytes: Buffer.from("no match"), all: false, terminated: true },
    ]), [[{ start: 1, end: 1 + pattern.length }], pattern === "a" ? [{ start: 4, end: 5 }] : []]);
  });
}

for (const [pattern, limits, diagnostic] of [
  ["\xff".repeat(32), { maxWork: 16 }, /work/],
  ["\u0100", {}, /byte strings/],
] as const) test("fixed byte patterns retain admission and resource limits: " + diagnostic, async t => {
  const executor = new RegexExecutor(createBoundedRegexProvider(limits));
  t.after(() => executor.dispose());
  const session = executor.open(new AbortController().signal);
  t.after(() => session.close());
  await assert.rejects(session.run({ kind: "grep", patterns: [pattern], fixed: true, extended: false,
    insensitive: false, whole: false, word: false },
  [{ bytes: Uint8Array.of(255), all: false, terminated: true }]), diagnostic);
});
