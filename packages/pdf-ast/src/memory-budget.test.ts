import { expect, it } from "vitest";
import { PdfMemoryBudget } from "./memory-budget.js";

it("retains the host allowance across independently limited PDF operations", () => {
  const host = new PdfMemoryBudget(32);
  const first = new PdfMemoryBudget(24, host), second = new PdfMemoryBudget(24, host);
  const releaseFirst = first.reserve(24);
  expect(() => second.reserve(16)).toThrow("PDF working-memory");
  expect(second.liveBytes).toBe(0);
  expect(host.liveBytes).toBe(24);
  releaseFirst(); releaseFirst();
  const releaseSecond = second.reserve(16);
  expect(host.liveBytes).toBe(16);
  expect(() => second.reserve(9)).toThrow("PDF working-memory");
  expect(host.liveBytes).toBe(16);
  releaseSecond();
  expect(host.liveBytes).toBe(0);
});

it("preserves a host failure without consuming the child's allowance", () => {
  const failure = new Error("host refused memory");
  const budget = new PdfMemoryBudget(32, { reserve() { throw failure; } });
  expect(() => budget.reserve(16)).toThrow(failure);
  expect(budget.liveBytes).toBe(0);
});
