import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

const config = { kind: "grep", extended: true, perl: true, fixed: false, caseMode: "sensitive", whole: false, word: false, nullData: false } as const;
const references = [String.raw`\k<x>`, String.raw`\k'x'`, String.raw`\k{x}`, String.raw`\g{x}`, "(?P=x)"];

// Recorded GNU grep 3.11 -oP, C.UTF-8: exact matched bytes (excluding line separators).
for (const [pattern, input, expected] of [
  ...references.map(reference => [`(?<x>a+)b${reference}`, "aba", ["aba"]] as const),
  [String.raw`(a+)b\1`, "aba", ["aba"]],
  [String.raw`(?<x>a+)b\1`, "aba", ["aba"]],
  [String.raw`(?<x>ab|a)b\k<x>`, "aba abbab", ["aba", "abbab"]],
  [String.raw`(?:(?<x>a)|b)\k<x>`, "aa bb", ["aa"]],
  [String.raw`\k<x>(?<x>a)|b`, "aa b", ["b"]],
  [String.raw`(?i)(?<x>é)\k<x>`, "Éé éÉ", ["Éé", "éÉ"]],
  [String.raw`(?<x>🦊)\k<x>`, "🦊🦊", ["🦊🦊"]],
] as const) test(`Perl named backreference: ${pattern}`, () => {
  const prepared = prepareErgonomicRegex([pattern], config);
  if (prepared.mode !== "vm") assert.fail("expected capture VM");
  const bytes = new TextEncoder().encode(input);
  assert.deepEqual(prepared.vm.matchBytes(bytes, true).map(({ start, end }) => bytes.slice(start, end)),
    expected.map(value => new TextEncoder().encode(value)));
});

for (const pattern of [
  ...references,
  String.raw`(?<x>a)\k<x`, String.raw`(?<x>a)\k<>`, String.raw`(?<x>a)\k`,
  String.raw`(?<x>a)\g<x>`, String.raw`(?<x>a)\g'x'`,
]) test(`rejects unknown, malformed or excluded Perl reference: ${pattern}`, () => {
  assert.throws(() => prepareErgonomicRegex([pattern], config), /reference/);
});

test("named backreferences keep the execution budget", () => {
  const prepared = prepareErgonomicRegex([String.raw`(?<x>a+)b\k<x>`], config);
  if (prepared.mode !== "vm") assert.fail("expected capture VM");
  assert.throws(() => prepared.vm.matchBytes(new TextEncoder().encode("a".repeat(1000)), true), /execution limit exceeded/);
});
