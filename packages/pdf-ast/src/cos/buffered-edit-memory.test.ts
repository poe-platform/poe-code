import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { PdfMemoryBudget, PdfMemoryArena } from "../memory-budget.js";
import { cosStream } from "../ast.js";

it("admits stream compression scratch before constructing encoded bytes", () => {
  const bytes = new Uint8Array(8192).fill(37);
  for (const maximum of [16384, 4194304]) {
    const budget = new PdfMemoryBudget(maximum), memory = new PdfMemoryArena(budget);
    try {
      if (maximum === 16384) expect(() => cosStream(bytes, { compress: true, memory })).toThrow("memory");
      else expect(cosStream(bytes, { compress: true, memory }).rawBytes).toEqual(cosStream(bytes, { compress: true }).rawBytes);
    } finally { budget.close(); }
    expect(budget.liveBytes).toBe(0);
  }
});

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
