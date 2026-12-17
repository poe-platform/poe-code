import assert from "node:assert/strict";
import test from "node:test";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor } from "./execution/portable.js";
import { exprMatchCeilings, type BreSearchDescriptor } from "./execution/protocol.js";

// Recorded GNU BRE behavior in en_US.UTF-8, plus Swedish alphabet ordering.
for (const fixture of [
  { pattern: "[a-z]", subject: "é", collate: "en_US.UTF-8", matched: true },
  { pattern: "[a-z]", subject: "A", collate: "en_US.UTF-8", matched: false },
  { pattern: "[a-z]", subject: "B", collate: "en_US.UTF-8", matched: false },
  { pattern: "[a-z]", subject: "ä", collate: "sv_SE.UTF-8", matched: false },
  { pattern: "[a-z]", subject: "ä", collate: "de_DE.UTF-8", matched: true },
  { pattern: "[a-z]", subject: "é", collate: "C.UTF-8", matched: false },
  { pattern: "[[=e=]]", subject: "É", collate: "en_US.UTF-8", matched: true },
  { pattern: "[[=e=]]", subject: "É", collate: "C", matched: false },
  { pattern: "[e]", subject: "é", collate: "en_US.UTF-8", matched: false },
  { pattern: "[[.e.]]", subject: "é", collate: "en_US.UTF-8", matched: false },
]) {
  test(`BRE locale ${fixture.collate}: ${fixture.pattern} / ${fixture.subject}`, async context => {
    const executor = new RegexExecutor(createBoundedRegexProvider());
    context.after(() => executor.dispose());
    const session = executor.open(new AbortController().signal);
    context.after(() => session.close());
    const descriptor: BreSearchDescriptor = {
      kind: "bre-search", pattern: new TextEncoder().encode(`^${fixture.pattern}$`),
      profile: "utf8-scalar", collate: fixture.collate, limits: exprMatchCeilings,
    };
    const subject = new TextEncoder().encode(fixture.subject);
    // Both transport paths must retain locale, including reuse of compiled patterns.
    for (const result of [await session.searchBre(descriptor, subject), await session.searchBreSync(descriptor, subject)]) {
      assert.equal(result.matched, fixture.matched);
      assert.deepEqual(result.overall, fixture.matched ? { start: 0, end: subject.length } : null);
      assert.ok(result.steps > 0);
    }
  });
}

test("locale matching retains work limits after compilation is cached", async context => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  context.after(() => executor.dispose());
  const session = executor.open(new AbortController().signal);
  context.after(() => session.close());
  const descriptor: BreSearchDescriptor = {
    kind: "bre-search", pattern: new TextEncoder().encode("[a-z]"), profile: "utf8-scalar",
    collate: "en_US.UTF-8", limits: exprMatchCeilings,
  };
  const subject = new TextEncoder().encode("é");
  const result = await session.searchBre(descriptor, subject);
  assert.equal((await session.searchBre({ ...descriptor, limits: { ...exprMatchCeilings, maxSteps: result.steps } }, subject)).matched, true);
  await assert.rejects(session.searchBre({ ...descriptor, limits: { ...exprMatchCeilings, maxSteps: result.steps - 1 } }, subject), { category: "limit" });
});

test("locale transport rejects accessors and oversized names before reading them", async context => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  context.after(() => executor.dispose());
  const session = executor.open(new AbortController().signal);
  context.after(() => session.close());
  const descriptor: BreSearchDescriptor = {
    kind: "bre-search", pattern: new TextEncoder().encode("a"), profile: "utf8-scalar",
    collate: "x".repeat(129), limits: exprMatchCeilings,
  };
  await assert.rejects(session.searchBre(descriptor, new Uint8Array()), { code: "PROTOCOL" });
  Object.defineProperty(descriptor, "collate", { get() { assert.fail("locale accessor must not be invoked"); } });
  await assert.rejects(session.searchBre(descriptor, new Uint8Array()), { code: "PROTOCOL" });
});
