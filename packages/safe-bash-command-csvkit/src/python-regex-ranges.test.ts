import assert from "node:assert/strict";
import { test } from "vitest";
import reference from "../../../docs/csvkit/python-regex-reference.json" with { type: "json" };
import { compilePythonSearch, CsvkitBlocked } from "./python-regex.js";

test("escaped ranges replay the frozen Python observation", () => {
  const item = reference.cases[52]!;
  const search = compilePythonSearch(item.pattern, () => {}, 1000, () => {});
  assert.deepEqual(item.texts.map(search), item.reference.matches);
});

test("literal and escaped endpoints share inclusive code-point ranges", () => {
  for (const pattern of ["[a-z]", String.raw`[\x61-z]`, String.raw`[a-\x7a]`, String.raw`[\x61-\x7a]`,
    String.raw`[\u0061-\U0000007a]`, String.raw`[\141-\172]`,
    String.raw`[\N{LATIN SMALL LETTER A}-\N{LATIN SMALL LETTER Z}]`]) {
    const search = compilePythonSearch(pattern, () => {}, 10_000, () => {});
    assert.deepEqual(["a", "m", "z", "A", "`", "{", ""].map(search), [true, true, true, false, false, false, false], pattern);
  }
  for (const pattern of ["[\ue000-😀]", String.raw`[\ue000-\U0001f600]`]) {
    const search = compilePythonSearch(pattern, () => {}, 1000, () => {});
    assert.deepEqual(["\ue000", "\uffff", "𐀀", "😀", "😁", "a"].map(search), [true, true, true, true, false, false]);
  }
  const insensitive = compilePythonSearch(String.raw`(?i)[\x61-\x7a]`, () => {}, 1000, () => {});
  assert.deepEqual(["A", "Z", "İ", "ſ", "1"].map(insensitive), [true, true, true, true, false]);
  const negated = compilePythonSearch(String.raw`[^\x61-\x7a]`, () => {}, 1000, () => {});
  assert.deepEqual(["a", "m", "z", "A"].map(negated), [false, false, false, true]);
  const hyphen = compilePythonSearch(String.raw`[\x61-]`, () => {}, 1000, () => {});
  assert.deepEqual(["a", "-", "b"].map(hyphen), [true, true, false]);
});

test("descending ranges and category endpoints remain rejected", () => {
  for (const pattern of ["[z-a]", String.raw`[\x7a-\x61]`, String.raw`[\U0001f600-\ue000]`,
    String.raw`[\d-z]`, String.raw`[a-\w]`, String.raw`[a-\x6]`, String.raw`[a-\U00110000]`]) {
    assert.throws(() => compilePythonSearch(pattern, () => {}, 1000, () => {}), CsvkitBlocked, pattern);
  }
});

test("escaped ranges retain finite compile/search work and caller resource failures", () => {
  const pattern = String.raw`[\x61-\x7a]`;
  assert.throws(() => compilePythonSearch(pattern, () => {}, 5, () => {}), /work budget/);
  const limited = compilePythonSearch(pattern, () => {}, 40, () => {});
  assert.equal(limited("a"), true);
  assert.equal(limited("A"), false);
  assert.throws(() => { for (let i = 0; i < 10; i++) limited("a"); }, /work budget/);
  const reason = new Error("caller exhausted");
  let retained = 0;
  assert.throws(() => compilePythonSearch(pattern, () => {}, Infinity, bytes => {
    retained += bytes;
    if (retained > 64 + pattern.length * 8 + 128 + 96) throw reason;
  }), error => error === reason);
  assert.throws(() => compilePythonSearch(pattern, () => { throw reason; }, Infinity, () => {}), error => error === reason);
  assert.throws(() => compilePythonSearch(pattern, () => {}, Infinity, () => { throw reason; }), error => error === reason);
  for (const resource of ["work", "memory"] as const) {
    let exhausted = false;
    const check = () => { if (exhausted) throw reason; };
    const search = compilePythonSearch(pattern, resource === "work" ? check : () => {}, Infinity,
      resource === "memory" ? check : () => {});
    assert.equal(search("a"), true);
    exhausted = true;
    assert.throws(() => search("a"), error => error === reason);
  }
});
