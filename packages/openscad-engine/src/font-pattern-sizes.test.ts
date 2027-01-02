import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import { selectTextFont } from "./text-layout.js";
import reference from "./font-pattern-sizes.native.json" with { type: "json" };

test.each(reference.cases)("font pattern family and size syntax: $font", async row => {
  const evaluation = await evaluateScad(row.source);
  expect(evaluation.diagnostics).toEqual([]);
  const expected = row.expected.trim().split("\n");
  expect(evaluation.echoes[0]!.text).toBe(expected[0]);
  const advance = JSON.parse(evaluation.echoes[1]!.text.slice(6)) as number[];
  const expectedAdvance = JSON.parse(expected[1]!.slice(6)) as number[];
  expectedAdvance.forEach((value, index) => expect(Math.abs(advance[index]! - value)).toBeLessThanOrEqual(Math.max(0.0001, Math.abs(value) * 1e-5)));
});

test.each(["Missing,".repeat(1000), `Missing-${"12,".repeat(1000)}`])("font pattern scanning yields and accepts cancellation", pattern => {
  const reason = new Error("font pattern cancelled");
  let steps = 0;
  const selection = selectTextFont(pattern, [], () => {
    if (++steps === 32) throw reason;
    return true;
  });
  for (let i = 0; i < 31; i++) expect(selection.next().done).toBe(false);
  expect(() => selection.next()).toThrow(reason);
  const recovery = selectTextFont("Liberation Mono-12", [], () => false).next();
  expect(recovery.done).toBe(true);
  expect(recovery.value?.family).toBe("Liberation Mono");
});
