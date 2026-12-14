import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { PdfMemoryBudget } from "../memory-budget.js";

it.each([{}, { objectStreams: "generate" as const }, { qdf: true }, { linearize: true }, { incremental: true }])("keeps buffered edits and output under the parser's shared allowance (%j)", options => {
  const original = PdfDocument.create(); original.addPage().drawText("budgeted output", { x: 10, y: 20 });
  const bytes = original.save(), memoryBudget = new PdfMemoryBudget(16777216);
  try {
    const document = PdfDocument.load(bytes, { memoryBudget });
    document.getPage(0).setRotation(90);
    const release = memoryBudget.reserve(memoryBudget.maxMemoryBytes - memoryBudget.liveBytes - 128);
    expect(() => document.save(options)).toThrow("working-memory");
    release();
    const expected = PdfDocument.load(bytes); expected.getPage(0).setRotation(90);
    expect(document.save(options)).toEqual(expected.save(options));
  } finally { memoryBudget.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
});
