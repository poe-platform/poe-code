import { expect, it, vi } from "vitest";
import { cosDict } from "../ast.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { decodePdfStreamChunks } from "./filter-stream.js";
import { decodeCcittFaxChunks } from "./ccitt.js";

it("charges owned stream-output copies until the consumer resumes", async () => {
  const memoryBudget = new PdfMemoryBudget(4);
  async function* input() { yield Uint8Array.of(1, 2, 3, 4); }
  const first = decodePdfStreamChunks(cosDict([]), input(), { chunkBytes: 4, memoryBudget });
  expect((await first.next()).value).toEqual(Uint8Array.of(1, 2, 3, 4));
  const second = decodePdfStreamChunks(cosDict([]), input(), { chunkBytes: 4, memoryBudget });
  try { await expect(second.next()).rejects.toThrow("PDF working-memory"); }
  finally { await first.return(undefined); await second.return(undefined); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("admits fax rows before opening input and releases them after early return", async () => {
  // Group 4 vertical-0 encodes an all-white eight-pixel row in one bit.
  const open = vi.fn(async function* () { yield Uint8Array.of(128); });
  const low = new PdfMemoryBudget(2);
  await expect(decodeCcittFaxChunks(open, { K: -1, Columns: 8, Rows: 1 }, { memoryBudget: low }).next()).rejects.toThrow("PDF working-memory");
  expect(open).not.toHaveBeenCalled();
  expect(low.liveBytes).toBe(0);
  const memoryBudget = new PdfMemoryBudget(3);
  const stream = decodeCcittFaxChunks(open, { K: -1, Columns: 8, Rows: 1 }, { memoryBudget });
  expect((await stream.next()).value).toEqual(Uint8Array.of(255));
  await stream.return(undefined);
  expect(memoryBudget.liveBytes).toBe(0);
});
