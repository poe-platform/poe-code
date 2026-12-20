import { expect, it, vi } from "vitest";
import { rangeFileSystem } from "../../testing/fuse.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfFileSource } from "../source.js";
import { parseCosRangeObject } from "./range-parser.js";

it.each([40, 61])("checks stream keywords near byte %i without refilling earlier source pages", async streamAt => {
  const header = "1 0 obj << /Length 4 >>";
  const text = header + " ".repeat(streamAt - header.length - 4) + "% s\nstream\nDATA\n% e\nendstream\nendobj";
  // Trailing bytes make speculative reads cross the page containing the keyword.
  const bytes = new TextEncoder().encode(text.padEnd(192, " "));
  const read = vi.fn(async (at: number, length: number) => bytes.slice(at, at + length));
  const close = vi.fn(async () => {});
  const memoryBudget = new PdfMemoryBudget(8192);
  const source = await PdfFileSource.open(rangeFileSystem(() => bytes.length, read, close), "/in.pdf", {
    chunkBytes: 64, memoryBudget,
  });
  try {
    const object = await parseCosRangeObject(source, 0);
    expect(object.stream).toEqual({ start: streamAt + 7, end: streamAt + 11 });
    expect(new TextDecoder().decode(bytes.subarray(object.stream!.start, object.stream!.end))).toBe("DATA");
    expect(object.span).toEqual({ start: 0, end: text.indexOf("endstream") + 9 });
    expect(read.mock.calls).toEqual([[0, 64], [64, 64]]);
    expect(close).not.toHaveBeenCalled();
  } finally { await source.close(); }
  expect(close).toHaveBeenCalledOnce();
  expect(memoryBudget.liveBytes).toBe(0);
});
