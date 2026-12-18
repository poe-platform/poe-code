import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

const config = {
  kind: "grep", fixed: false, caseMode: "sensitive", whole: false,
  word: true, nullData: false, forceVm: true,
} as const;

// Whole-word selection constrains the neighboring characters, not the token:
// GNU grep documents that -w @ matches a line containing only @, unlike \\<@\\>.
for (const profile of [
  { kind: "grep", extended: false },
  { kind: "grep", extended: true },
  { kind: "grep", perl: true },
  { kind: "rg" },
  { kind: "rg", perl: true },
] as const) {
  for (const fixed of [false, true]) {
    test(`whole-word neighbors: ${JSON.stringify(profile)}, fixed=${fixed}`, () => {
      for (const [pattern, input, expected] of [
        ["@", " @ ", [{ start: 1, end: 2 }]],
        ["@", "@", [{ start: 0, end: 1 }]],
        ["@", "a@ @b _@ @2 @", [{ start: 12, end: 13 }]],
        ["@foo@", " @foo@ ", [{ start: 1, end: 6 }]],
        ["foo", " foo food _foo foo2", [{ start: 1, end: 4 }]],
        ["", " ", [{ start: 0, end: 0 }, { start: 1, end: 1 }]],
        ["", "a", []],
      ] as const) {
        const prepared = prepareErgonomicRegex([pattern], { ...config, ...profile, fixed });
        if (prepared.mode !== "vm") assert.fail("expected VM matcher");
        assert.deepEqual(prepared.vm.matchBytes(Buffer.from(input), true), expected, `${pattern} on ${input}`);
      }
    });
  }
}

test("whole-word assertions participate in alternative selection and backtracking", () => {
  for (const [pattern, input, expected] of [
    ["@|@foo", "@foo", [{ start: 0, end: 4 }]],
    ["@.*", "@ a", [{ start: 0, end: 3 }]],
    ["@.*?", "@ a", [{ start: 0, end: 1 }]],
    ["@(?= )", "@ ", [{ start: 0, end: 1 }]],
  ] as const) {
    const prepared = prepareErgonomicRegex([pattern], { ...config, extended: true, perl: true });
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.deepEqual(prepared.vm.matchBytes(Buffer.from(input), true), expected);
  }
});

test("explicit word assertions still require a word character inside the match", () => {
  for (const pattern of [String.raw`\<@\>`, String.raw`\b@\b`]) {
    const prepared = prepareErgonomicRegex([pattern], config);
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.deepEqual(prepared.vm.matchBytes(Buffer.from(" @ "), true), []);
  }
});

test("whole-word selection preserves the profile's Unicode word classification", () => {
  for (const kind of ["rg", "grep"] as const) {
    const prepared = prepareErgonomicRegex(["@"], { ...config, kind });
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.deepEqual(prepared.vm.matchBytes(Buffer.from("é@ @é"), true),
      kind === "rg" ? [] : [{ start: 2, end: 3 }, { start: 4, end: 5 }]);
  }
});

test("whole-line selection takes precedence over whole-word selection", () => {
  const prepared = prepareErgonomicRegex(["@"], { ...config, whole: true });
  if (prepared.mode !== "vm") assert.fail("expected VM matcher");
  assert.deepEqual(prepared.vm.matchBytes(Buffer.from("@"), true), [{ start: 0, end: 1 }]);
  assert.deepEqual(prepared.vm.matchBytes(Buffer.from(" @ "), true), []);
});
