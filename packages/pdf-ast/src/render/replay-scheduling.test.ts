import { expect, it, vi } from "vitest";
import type { PdfPixelStorage, PdfStoredOperations } from "../ast.js";
import { StoredOperationsWriter } from "../content/stored-operations.js";
import { renderOperationStreamWindow } from "./raster.js";

async function capture(count: number): Promise<PdfStoredOperations> {
  const bytes = new Uint8Array(count * 512 + 65536);
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async write(at, value) { bytes.set(value, at); },
    async read(at, length) { return bytes.subarray(at, at + length); }
  };
  const writer = new StoredOperationsWriter(storage);
  for (let i = 0; i < count; i++) await writer.append({ kind: "path", value: {
    segments: [{ kind: "rect", x: 0, y: 0, width: 2, height: 2 }],
    strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
  } });
  return writer.snapshot();
}

it("lets a short raster replay use its initial time budget", async () => {
  const stored = await capture(64);
  vi.useFakeTimers();
  const clock = vi.spyOn(performance, "now").mockReturnValue(100);
  const timer = vi.spyOn(globalThis, "setTimeout");
  try {
    const work = renderOperationStreamWindow({ width: 2, height: 2 }, stored,
      { x: 0, y: 0, width: 2, height: 2 }, { scale: 1 });
    await vi.runAllTimersAsync();
    const bitmap = await work;
    expect(bitmap.data).toEqual(Uint8Array.from({ length: 16 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0));
    expect(timer).not.toHaveBeenCalled();
  } finally { timer.mockRestore(); clock.mockRestore(); vi.useRealTimers(); }
});

it.each(["work", "time"] as const)("still yields and cancels raster replay when its %s budget is exhausted", async budget => {
  const stored = await capture(budget === "time" ? 64 : 1200);
  const controller = new AbortController(), reason = new Error("cancel replay");
  const clock = vi.spyOn(performance, "now").mockReturnValue(100);
  if (budget === "time") clock.mockReturnValueOnce(92);
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(renderOperationStreamWindow({ width: 2, height: 2 }, stored,
      { x: 0, y: 0, width: 2, height: 2 }, { scale: 1, signal: controller.signal })).rejects.toBe(reason);
  } finally { clearTimeout(timer); clock.mockRestore(); }
});
