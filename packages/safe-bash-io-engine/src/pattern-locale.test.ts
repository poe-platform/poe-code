import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesPattern } from "./shell/pattern.js";

function work(remaining = 10000) {
  return { remaining, signal: new AbortController().signal,
    exhausted(): never { throw new Error("pattern budget exhausted"); } };
}

// GNU Bash 5.2/glibc, with its default globasciiranges enabled.
for (const [locale, pattern, subject, expected] of [
  ["C", "[[.a.]]", "a", true],
  ["C", "[[.a.]-[.z.]]", "m", true],
  ["C", "[[.a.]-[.z.]]", "1", false],
  ["C", "[[=a=]]", "a", true],
  ["C", "[[=e=]]", "é", false],
  ["C", "[[:alpha:]]", "é", false],
  ["C.UTF-8", "[[:alpha:]]", "é", true],
  ["en_US.UTF-8", "[[:alpha:]]", "é", true],
  ["en_US.UTF-8", "[[:digit:]]", "٣", false],
  ["en_US.UTF-8", "[a-z]", "é", false],
  ["en_US", "[a-z]", "b", true],
  ["en_US.UTF-8", "[[=e=]]", "É", true],
  ["en_US.UTF-8", "[[.é.]]", "e", false],
  ["en_US.UTF-8", "@([[=e=]]|x)", "é", true],
  ["en_US.UTF-8", "[![:alpha:]]", "é", false],
] as const) test(`glob locale ${locale}: ${pattern} / ${subject}`, async () => {
  assert.equal(await matchesPattern(pattern, subject, work(), false, true,
    { collate: locale, ctype: locale }), expected);
});

test("locale brackets preserve work limits and cancellation", async () => {
  await assert.rejects(matchesPattern("[[=e=]]", "é", work(1), false, false,
    { collate: "en_US.UTF-8", ctype: "en_US.UTF-8" }), /budget exhausted/u);
  const controller = new AbortController();
  const reason = new Error("cancel matching");
  controller.abort(reason);
  await assert.rejects(matchesPattern("[[=e=]]", "é", { ...work(), signal: controller.signal }, false, false,
    { collate: "en_US.UTF-8", ctype: "en_US.UTF-8" }), error => error === reason);
});
