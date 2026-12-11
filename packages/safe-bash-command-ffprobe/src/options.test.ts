import { expect, it } from "vitest";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { resolveFfprobeLimits } from "./options.js";

it.each([undefined, {}, { maxInputBytes: undefined, maxOutputBytes: undefined }])("leaves omitted media quotas disabled: %j", options => {
  const limits = resolveFfprobeLimits(options);
  expect(limits.maxInputBytes).toBeUndefined();
  expect(limits.maxOutputBytes).toBeUndefined();
  const budget = new MediaBudgetTracker(limits);
  expect(() => budget.checkInputBytes(32 * 1024 * 1024 + 1)).not.toThrow();
  expect(() => budget.checkOutputBytes(1024 * 1024 + 1)).not.toThrow();
});

it("preserves supplied quotas and rejects bytes beyond them", () => {
  const limits = { maxInputBytes: 19, maxOutputBytes: 7, maxMemoryBytes: 123, maxCpuMs: 456 };
  expect(resolveFfprobeLimits(limits)).toEqual(limits);
  const budget = new MediaBudgetTracker(resolveFfprobeLimits(limits));
  expect(() => budget.checkInputBytes(19)).not.toThrow();
  expect(() => budget.checkInputBytes(20)).toThrow("maxInputBytes");
  expect(() => budget.checkOutputBytes(7)).not.toThrow();
  expect(() => budget.checkOutputBytes(8)).toThrow("maxOutputBytes");
});

for (const key of ["maxInputBytes", "maxOutputBytes"] as const) {
  it.each([0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(`rejects invalid supplied ${key}: %s`, value => {
    expect(() => resolveFfprobeLimits({ [key]: value })).toThrow("Invalid ffprobe limit");
  });
}
