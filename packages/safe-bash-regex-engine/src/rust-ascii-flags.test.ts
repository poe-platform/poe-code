import assert from "node:assert/strict";
import test from "node:test";
import { Pattern } from "./text/regex.js";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor } from "./execution/portable.js";

// Rust string Regex semantics. Pattern uses UTF-16 indices; rg uses UTF-8 bytes.
for (const [source, input, start, end] of [
  ["(?-u:\\w+)", "éx", 1, 2],
  ["(?-u:\\b)a", "猫a猫", 1, 2],
  ["(?-u:\\b)a(?-u:\\b)", "😀a😀", 2, 3],
  ["(?-u:\\B)a", "猫a", -1, -1],
  ["(?-u:\\B)a", "xa", 1, 2],
  ["(?-u:\\d+)", "١1", 1, 2],
  ["(?-u:\\s+)", "\u00a0 ", 1, 2],
  ["\\w+", "éx", 0, 2],
  ["\\d+", "١1", 0, 2],
  ["\\s+", "\u00a0 ", 0, 2],
  ["\\ba", "猫a", -1, -1],
  ["(?-u:\\w)(?u:\\w)(?-u:\\w)\\w", "aéb猫", 0, 4],
  ["(?-u:\\w(?u:\\w)\\w)\\w", "aéb猫", 0, 4],
  ["(?-u:\\w(?u:\\w)\\w)", "aé猫", -1, -1],
  ["(?:(?-u)\\w)\\w", "a猫", 0, 2],
  ["(?-u)\\w+(?u)\\w", "a猫", 0, 2],
  ["(?-u:\\b)a\\B", "猫a猫", 1, 2],
  ["(?-u:[a-z_0-9]+)", "éabc_1", 1, 6],
  ["(?-u:[\\w&&[a-z]]+)", "éabc_1", 1, 4],
  ["(?-u:[[:word:]]+)", "éabc_1", 1, 6],
  ["(?i-u:k)", "KK", 1, 2],
  ["(?i-u:[a-z]+)", "ſKSK", 2, 4],
  ["(?i-u:é)", "Éé", 1, 2],
  ["(?-u:\\x{E9})", "é", 0, 1],
  ["(?-u:\\u00E9)", "é", 0, 1],
  ["(?-u:é)", "é", 0, 1],
  ["(?-u:\\x61)", "éa", 1, 2],
  ["(?-u:a).", "a猫", 0, 2],
] as const) {
  test(`Rust ASCII scope ${source} on ${JSON.stringify(input)}`, async () => {
    const pattern = new Pattern(source, true, false, "rust-regex");
    const match = await pattern.find(input, { maxBufferBytes: 65536, step() {}, checkpoint() {} });
    assert.deepEqual(match && { start: match.start, end: match.end, text: match.groups[0] },
      start < 0 ? undefined : { start, end, text: input.slice(start, end) });
  });

  test(`bounded rg ASCII scope ${source} on ${JSON.stringify(input)}`, async context => {
    const executor = new RegexExecutor(createBoundedRegexProvider());
    const session = executor.open(new AbortController().signal);
    context.after(async () => { await session.close(); await executor.close(); });
    const bytes = new TextEncoder();
    assert.deepEqual(await session.run({
      kind: "rg", patterns: [source], fixed: false, case: "sensitive", whole: false, word: false, nullData: false,
    }, [{ bytes: bytes.encode(input), all: false, terminated: true }]), [start < 0 ? [] : [{
      start: bytes.encode(input.slice(0, start)).length, end: bytes.encode(input.slice(0, end)).length,
    }]]);
  });
}

for (const source of [
  "(?-u:.)", "(?s-u:.)", "(?-u:\\W)", "(?-u:\\D)", "(?-u:\\S)",
  "(?-u:[^a])", "(?-u:[[:^ascii:]])", "(?-u:[a-z&&[^b]])",
  "(?-u:\\xFF)", "(?-u:[\\x80-\\xFF])", "(?-u:[é])",
  "(?-u:\\p{ASCII})", "(?-u:[\\p{ASCII}])", "(?-u:a(?u:.) .)",
]) test(`Rust ASCII scope rejects unsafe or Unicode-only syntax ${source}`, async context => {
  assert.throws(() => new Pattern(source, true, false, "rust-regex"), /invalid UTF-8|Unicode not allowed/);
  const executor = new RegexExecutor(createBoundedRegexProvider());
  const session = executor.open(new AbortController().signal);
  context.after(async () => { await session.close(); await executor.close(); });
  await assert.rejects(session.run({
    kind: "rg", patterns: [source], fixed: false, case: "sensitive", whole: false, word: false, nullData: false,
  }, [{ bytes: new TextEncoder().encode("abc"), all: false, terminated: true }]), /invalid UTF-8|Unicode not allowed/);
});

test("bounded rg ASCII scopes retain work limits", async context => {
  const executor = new RegexExecutor(createBoundedRegexProvider({ maxWork: 300 }));
  const session = executor.open(new AbortController().signal);
  context.after(async () => { await session.close(); await executor.close(); });
  await assert.rejects(session.run({
    kind: "rg", patterns: ["(?-u:(a?)*z)"], fixed: false, case: "sensitive", whole: false, word: false, nullData: false,
  }, [{ bytes: new TextEncoder().encode("a".repeat(40)), all: true, terminated: true }]), /limit/);
});

test("bounded rg ASCII scopes yield to cancellation", async context => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  const controller = new AbortController();
  const session = executor.open(controller.signal);
  context.after(async () => { await session.close(); await executor.close(); });
  const reason = new Error("cancel ASCII matching");
  const pending = session.run({
    kind: "rg", patterns: ["(?-u:(a?)*z)"], fixed: false, case: "sensitive", whole: false, word: false, nullData: false,
  }, [{ bytes: new TextEncoder().encode("a".repeat(4000)), all: false, terminated: true }]);
  const timer = setImmediate(() => controller.abort(reason));
  try { await assert.rejects(pending, error => error === reason); }
  finally { clearImmediate(timer); }
});
