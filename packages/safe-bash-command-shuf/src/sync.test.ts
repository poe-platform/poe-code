import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncShuf } from "./index.js";

// GNU coreutils 9.7 skips input entirely when the requested head count is zero.
for (const count of [["-n0"], ["-n", "0"], ["--head-count=0"]]) {
  test(`synchronous shuf ${count.join(" ")} skips named input`, () => {
    const reads: string[] = [];
    assert.equal(evalSyncShuf(undefined, [...count, "/missing"], (path) => {
      reads.push(path);
      return undefined;
    }), "");
    assert.deepEqual(reads, []);
    assert.equal(evalSyncShuf(undefined, [...count, "/missing"]), "");
  });
}

test("synchronous shuf with a positive count reads named input", () => {
  const reads: string[] = [];
  assert.equal(evalSyncShuf(undefined, ["-n1", "/one"], (path) => {
    reads.push(path);
    return new TextEncoder().encode("one\n");
  }), "one\n");
  assert.deepEqual(reads, ["/one"]);
  assert.equal(evalSyncShuf(undefined, ["-n1", "/missing"], () => undefined), undefined);
});

test("synchronous shuf validates operands before skipping input", () => {
  assert.equal(evalSyncShuf(undefined, ["-n0", "/one", "/two"]), undefined);
});

// Recorded GNU coreutils 9.4 pipe results. A finite stdin sample uses reservoir
// sampling, including a random draw before discovering EOF.
for (const [seed, input, flags, expected] of [
  ["zero", "a\nb\nc\nd\ne\n", ["-n1"], "e\n"],
  ["zero", "a\nb\nc\nd\ne\n", ["-n3"], "e\nb\nc\n"],
  ["mix", "a\nb\nc\nd\ne\n", ["--head-count=3"], "c\nb\na\n"],
  ["zero", "one\0two\0three", ["-z", "-n1"], "three\0"],
  ["mix", "one\0two\0three", ["-z", "-n3"], "two\0three\0one\0"],
  ["mix", "one\0two\0three", ["-z", "-n8"], "two\0one\0three\0"],
] as const) {
  for (const operands of [[], ["-"]]) {
    test(`synchronous shuf matches seeded stdin or falls back: ${seed} ${[...flags, ...operands].join(" ")}`, () => {
      const random = Uint8Array.from({ length: 4096 }, (_, i) => seed === "zero" ? 0 : (19 + 73 * i) % 256);
      const result = evalSyncShuf(new TextEncoder().encode(input),
        ["--random-source=random.bin", ...flags, ...operands],
        path => path === "random.bin" ? random : undefined);
      if (result !== undefined) assert.equal(result, expected);
    });
  }
}

for (const [args, expected] of [
  [["-n1", "input.bin"], "a\n"],
  [["-n1", "-e", "a", "b", "c"], "a\n"],
  [["-n1", "-i1-5"], "1\n"],
  [["-r", "-n3"], "a\na\na\n"],
  [[], "a\nb\nc\nd\ne\n"],
] as const) {
  test(`synchronous shuf keeps seeded permutation modes: ${args.join(" ")}`, () => {
    const input = new TextEncoder().encode("a\nb\nc\nd\ne\n");
    assert.equal(evalSyncShuf(input, ["--random-source=random.bin", ...args],
      path => path === "random.bin" ? new Uint8Array(4096) : path === "input.bin" ? input : undefined), expected);
  });
}

test("synchronous shuf zero-count stdin still skips sampling", () => {
  assert.equal(evalSyncShuf(new TextEncoder().encode("a\nb\n"), ["-n0", "-"]), "");
});
