import assert from "node:assert/strict";
import test from "node:test";
import { Pattern } from "./text/regex.js";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor } from "./execution/portable.js";

// Matches checked against Rust regex 1.12.3 and ripgrep 16.0.0.
// These offsets are UTF-16; the bounded rg routes return UTF-8 byte offsets.
for (const [source, input, start, end] of [
  ["(?i)[a&&A]", "a", 0, 1],
  ["(?i)[a&&A]", "A", 0, 1],
  ["(?i)[[a]&&[A]]", "a", 0, 1],
  ["(?i)[[a]&&[A]]", "A", 0, 1],
  ["(?i)[a--A]", "a", -1, -1],
  ["(?i)[a--A]", "A", -1, -1],
  ["(?i)[[a]--[A]]", "a", -1, -1],
  ["(?i)[[a]--[A]]", "A", -1, -1],
  ["(?i)[a~~A]", "a", -1, -1],
  ["(?i)[a~~A]", "A", -1, -1],
  ["(?i)[[a]~~[A]]", "a", -1, -1],
  ["(?i)[[a]~~[A]]", "A", -1, -1],
  ["(?i-u)[a&&A]", "a", 0, 1],
  ["(?i-u)[a&&A]", "A", 0, 1],
  ["(?i-u)[[a]&&[A]]", "a", 0, 1],
  ["(?i-u)[[a]&&[A]]", "A", 0, 1],
  ["(?i-u)[a--A]", "a", -1, -1],
  ["(?i-u)[a--A]", "A", -1, -1],
  ["(?i-u)[[a]--[A]]", "a", -1, -1],
  ["(?i-u)[[a]--[A]]", "A", -1, -1],
  ["(?i-u)[a~~A]", "a", -1, -1],
  ["(?i-u)[a~~A]", "A", -1, -1],
  ["(?i-u)[[a]~~[A]]", "a", -1, -1],
  ["(?i-u)[[a]~~[A]]", "A", -1, -1],
  ["[a&&A]", "a", -1, -1],
  ["[a&&A]", "A", -1, -1],
  ["[a--A]", "a", 0, 1],
  ["[a--A]", "A", -1, -1],
  ["[a~~A]", "a", 0, 1],
  ["[a~~A]", "A", 0, 1],
  ["(?i)[[:^lower:]]", "a", -1, -1],
  ["(?i)[[:^lower:]]", "A", -1, -1],
  ["(?i)[[:^lower:]]", "é", 0, 1],
  ["(?i)[^[:lower:]]", "a", -1, -1],
  ["(?i)[^[:lower:]]", "A", -1, -1],
  ["(?i)[^[:lower:]]", "é", 0, 1],
  ["(?i)[[:^upper:]]", "a", -1, -1],
  ["(?i)[[:^upper:]]", "A", -1, -1],
  ["(?i)[[:^upper:]]", "é", 0, 1],
  ["(?i)[^[:upper:]]", "a", -1, -1],
  ["(?i)[^[:upper:]]", "A", -1, -1],
  ["(?i)[^[:upper:]]", "é", 0, 1],
  ["(?i)[a-z--AEIOU]+", "AaBc", 2, 4],
  ["(?i)[a-z--AEIOU]+", "AEIOU", -1, -1],
  ["(?i)[a-z--AEIOU]+", "bcDF", 0, 4],
  ["(?i)[a-z--AEIOU]+", "ébc", 1, 3],
] as const) {
  test(`Rust class operations ${source} on ${JSON.stringify(input)}`, async () => {
    const pattern = new Pattern(source, true, false, "rust-regex");
    const match = await pattern.find(input, { maxBufferBytes: 65536, step() {}, checkpoint() {} });
    assert.deepEqual(match && { start: match.start, end: match.end, groups: Array.from(match.groups) },
      start < 0 ? undefined : { start, end, groups: [input.slice(start, end)] });
  });

  for (const externalFlag of [false, true]) {
    test(`bounded rg class operations ${externalFlag ? "case option" : "inline flag"}: ${source} on ${JSON.stringify(input)}`, async context => {
      const executor = new RegexExecutor(createBoundedRegexProvider());
      const session = executor.open(new AbortController().signal);
      context.after(async () => { await session.close(); await executor.close(); });
      const bytes = new TextEncoder();
      const pattern = externalFlag ? source.replace("(?i)", "").replace("(?i-u)", "(?-u)") : source;
      assert.deepEqual(await session.run({
        kind: "rg", patterns: [pattern], case: externalFlag && source.startsWith("(?i") ? "insensitive" : "sensitive",
        fixed: false, whole: false, word: false, nullData: false,
      }, [{ bytes: bytes.encode(input), all: false, terminated: true }]), [start < 0 ? [] : [{
        start: bytes.encode(input.slice(0, start)).length, end: bytes.encode(input.slice(0, end)).length,
      }]]);
    });
  }
}
