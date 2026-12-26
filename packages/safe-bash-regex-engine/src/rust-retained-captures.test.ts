import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { Pattern } from "./text/regex.js";

// Capture values recorded with Rust regex 1.12.3. Pattern offsets use UTF-16 indices.
for (const [source, input, groups, offsets] of [
  ["(a(b)?)+", "aba", ["aba", "a", "b"], [0, 3, 2, 3, 1, 2]],
  ["(a(b)?)*", "abaa", ["abaa", "a", "b"], [0, 4, 3, 4, 1, 2]],
  ["((a)|(b))*", "ab", ["ab", "b", "a", "b"], [0, 2, 1, 2, 0, 1, 1, 2]],
  ["(?P<outer>a(?P<inner>b)?)+", "aba", ["aba", "a", "b"], [0, 3, 2, 3, 1, 2]],
  ["(a(b)?)+", "ab", ["ab", "ab", "b"], [0, 2, 0, 2, 1, 2]],
  ["(a(b)?)+", "aa", ["aa", "a", undefined], [0, 2, 1, 2, undefined, undefined]],
] as const) test(`Rust regex keeps last participating captures: ${source} on ${input}`, async () => {
  const pattern = new Pattern(source, true, false, "rust-regex");
  const match = await pattern.find(input, { step() {}, checkpoint() {}, maxBufferBytes: 65536 });
  assert.ok(match);
  assert.equal(match.start, offsets[0]);
  assert.equal(match.end, offsets[1]);
  assert.deepEqual(match.groups, groups);
  for (let group = 1; group < groups.length; group++) {
    assert.equal(match.captureOffsets?.[group * 2], offsets[group * 2]);
    assert.equal(match.captureOffsets?.[group * 2 + 1], offsets[group * 2 + 1]);
  }
});

test("Rust regex retains named capture offsets in UTF-16 and resets them between matches", async () => {
  const pattern = new Pattern("(?P<outer>😀(?P<inner>é)?)+", true, false, "rust-regex");
  const budget = { step() {}, checkpoint() {}, maxBufferBytes: 65536 };
  const match = await pattern.find("x😀é😀", budget);
  assert.ok(match);
  assert.deepEqual(match.groups, ["😀é😀", "😀", "é"]);
  assert.equal(match.start, 1);
  assert.equal(match.end, 6);
  assert.deepEqual(match.captureOffsets?.slice(2), [4, 6, 3, 4]);
  assert.equal(pattern.groupNames.get("outer"), 1);
  assert.equal(pattern.groupNames.get("inner"), 2);
  const next = await pattern.find("😀😀", budget);
  assert.deepEqual(next?.groups, ["😀😀", "😀", undefined]);
  assert.equal(next?.captureOffsets?.[4], undefined);
  assert.equal(next?.captureOffsets?.[5], undefined);
});

for (const dialect of ["sed", "rust"] as const) test(`${dialect} still clears skipped nested captures`, async () => {
  const pattern = new Pattern("(a(b)?)+", true, false, dialect);
  const match = await pattern.find("aba", { step() {}, checkpoint() {}, maxBufferBytes: 65536 });
  assert.deepEqual(match?.groups, ["aba", "a", undefined]);
  assert.equal(match?.captureOffsets?.[4], undefined);
  assert.equal(match?.captureOffsets?.[5], undefined);
});

test("Rust regex retained captures respect matching work and storage limits", async () => {
  for (const options of [{ maxSteps: 200 }, { maxBufferBytes: 256 }]) {
    const context = { signal: new AbortController().signal } as CommandContext;
    const pattern = new Pattern("(a(b)?)+", true, false, "rust-regex");
    await pattern.prepare(new Budget(context, {}));
    await assert.rejects(pattern.find("ab".repeat(64), new Budget(context, options)), /limit exceeded/);
  }
});

test("Rust regex retained capture matching observes cancellation", async () => {
  const controller = new AbortController();
  const budget = new Budget({ signal: controller.signal } as CommandContext, {});
  const pattern = new Pattern("(a(b)?)+", true, false, "rust-regex");
  await pattern.prepare(budget);
  controller.abort(new Error("cancelled"));
  await assert.rejects(pattern.find("aba", budget), /cancelled/);
});
