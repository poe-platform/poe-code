import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it, vi } from "vitest";
import type { PdfPixelStorage } from "../ast.js";
import type { PdfRetainedPage } from "../retained-document.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

it.each(["short", "time", "work"] as const)("bounds capture scheduling by its %s budget", async budget => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(512 * 512);
  let end = 0, events = 0, closed = false, capturing = true, waits = 0;
  const imageStorage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async read(at, length) { return bytes.subarray(at, at + length); },
    async write(at, value) { bytes.set(value, at); }
  };
  const controller = new AbortController(), reason = new Error("cancel capture");
  const page = {
    async attributes() { return { mediaBox: [0, 0, 2, 2], cropBox: [0, 0, 2, 2], rotation: 0 }; },
    async *evaluateSteps() {
      try {
        for (; events < (budget === "short" ? 512 : 8192);) {
          events++;
          yield { captured: budget !== "short", operation: { kind: "path", value: {
            segments: [{ kind: "rect", x: 0, y: 0, width: 2, height: 2 }],
            strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
          } } };
        }
      } finally { closed = true; capturing = false; }
    }
  } as unknown as PdfRetainedPage;
  vi.useFakeTimers();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => budget === "time" && events >= 256 ? 108 : 100);
  const timeout = globalThis.setTimeout;
  const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation((...args) => {
    if (capturing) waits++;
    return timeout(...args);
  });
  try {
    const image = await renderRetainedPagePixels(page, { fs, directory: "/" },
      { scale: 1, imageStorage, signal: controller.signal });
    if (budget !== "short") timeout(() => controller.abort(reason), 0);
    const stream = image.pixels[Symbol.asyncIterator]();
    const next = stream.next().catch(error => error);
    await vi.runAllTimersAsync();
    const result = await next;
    if (budget === "short") {
      expect(result.value).toEqual(Uint8Array.from({ length: 16 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0));
      expect(waits).toBe(0);
      await stream.return?.();
    } else {
      expect(result).toBe(reason);
      expect(events).toBe(budget === "time" ? 256 : 4096);
      expect(waits).toBe(1);
    }
    expect(closed).toBe(true);
  } finally { timer.mockRestore(); clock.mockRestore(); vi.useRealTimers(); await fs.destroy(); }
});

it.each(["short", "time", "work"] as const)("bounds off-window replay scheduling by its %s budget", async budget => {
  const { StoredOperationsWriter, readStoredOperations } = await import("../content/stored-operations.js");
  const bytes = new Uint8Array(1024 * 1024);
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async read(at, length) { return bytes.subarray(at, at + length); },
    async write(at, value) { bytes.set(value, at); }
  };
  const writer = new StoredOperationsWriter(storage);
  for (let i = 0; i < (budget === "work" ? 4096 : 512); i++) await writer.append({ kind: "path", value: {
    segments: [{ kind: "rect", x: 100, y: 100, width: 2, height: 2 }],
    strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
  } });
  const controller = new AbortController(), reason = new Error("cancel off-window replay");
  vi.useFakeTimers();
  const clock = vi.spyOn(performance, "now").mockReturnValue(budget === "time" ? 108 : 100).mockReturnValueOnce(100);
  if (budget !== "short") setTimeout(() => controller.abort(reason), 0);
  const timer = vi.spyOn(globalThis, "setTimeout");
  try {
    const next = readStoredOperations(writer.snapshot(), controller.signal, [0, 0, 2, 2]).next().catch(error => error);
    await vi.runAllTimersAsync();
    if (budget === "short") {
      expect(await next).toEqual({ done: true, value: undefined });
      expect(timer).not.toHaveBeenCalled();
    } else {
      expect(await next).toBe(reason);
      expect(timer).toHaveBeenCalledTimes(1);
    }
  } finally { timer.mockRestore(); clock.mockRestore(); vi.useRealTimers(); }
});
