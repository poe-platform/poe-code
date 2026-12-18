import assert from "node:assert/strict";
import { test } from "vitest";
import reference from "../../../docs/csvkit/python-regex-reference.json" with { type: "json" };
import { compilePythonSearch, CsvkitBlocked } from "./python-regex.js";

test("inline comments preserve the frozen Python result and consume no subject characters", () => {
  const recorded = reference.cases.find(item => item.category === "comments")!;
  assert.deepEqual(recorded.texts.map(compilePythonSearch(recorded.pattern, () => {}, 1000, () => {})), recorded.reference.matches);
  for (const pattern of ["a(?#hello)b", "a(?#)b", "a(?#.*+?{}[]^$|()b", "a(?#)(?#)b"]) {
    const search = compilePythonSearch(pattern, () => {}, 1000, () => {});
    assert.deepEqual(["ab", "ac"].map(search), [true, false], pattern);
  }
  const repeated = compilePythonSearch("^a(?#comment)+b$", () => {}, 1000, () => {});
  assert.deepEqual(["ab", "aaab", "b"].map(repeated), [true, true, false]);
  for (const pattern of ["(?#", "a(?#hello"]) {
    assert.throws(() => compilePythonSearch(pattern, () => {}, 1000, () => {}), {
      name: "Error", message: "csvkit: unsupported or unqualified: Python regex syntax or diagnostic outside qualified subset"
    });
  }
});

test("each empty comment consumes finite compile work and observes caller cancellation", () => {
  const pattern = "(?#)(?#)(?#)";
  assert.throws(() => compilePythonSearch(pattern, () => {}, 2, () => {}), CsvkitBlocked);
  const reason = new Error("cancel comment compilation");
  let steps = 0;
  assert.throws(() => compilePythonSearch(pattern, () => {
    if (++steps === 2) throw reason;
  }, Infinity, () => {}), error => error === reason);
});

test("comment bodies, retained pattern storage and repeated searches remain bounded", () => {
  assert.throws(() => compilePythonSearch("a(?#hello)b", () => {}, 3, () => {}), /work budget/);
  const reason = new Error("retained pattern budget");
  assert.throws(() => compilePythonSearch("a(?#)b", () => {}, 1000, () => { throw reason; }), error => error === reason);
  const search = compilePythonSearch("a(?#)b", () => {}, 40, () => {});
  assert.equal(search("ab"), true);
  assert.throws(() => { for (let i = 0; i < 5; i++) search("ab"); }, /work budget/);
  let cancelled = false;
  const cancellable = compilePythonSearch("a(?#)b", () => { if (cancelled) throw reason; }, Infinity, () => {});
  assert.equal(cancellable("ac"), false);
  cancelled = true;
  assert.throws(() => cancellable("ab"), error => error === reason);
});
