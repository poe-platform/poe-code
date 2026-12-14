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
  expect(() => budget.reserve(16)).toThrow(failure.message);
  try { budget.reserve(16); } catch (error) { expect(error).toMatchObject({ code: "E_LIMIT" }); }
  expect(budget.liveBytes).toBe(0);
});

it("retires an invocation's outstanding reservations without resetting its allowance", () => {
  const host = new PdfMemoryBudget(32), invocation = new PdfMemoryBudget(24, host);
  const first = invocation.reserve(8), second = invocation.reserve(16);
  invocation.close(); invocation.close();
  expect(host.liveBytes).toBe(0);
  expect(invocation.liveBytes).toBe(0);
  first(); second();
  expect(host.liveBytes).toBe(0);
  expect(() => invocation.reserve(1)).toThrow("closed");
  host.reserve(32)();
});
