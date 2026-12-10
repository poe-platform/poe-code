import { expect, it, vi } from "vitest";
import { boundedTransfer } from "./index.js";

it("bounds a consumer's transfer and cancels its source through the public API", async () => {
  const cancel = vi.fn();
  const source = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(5)); },
    cancel
  });
  const abort = new AbortController();
  const reader = boundedTransfer(source, {
    maxChunkBytes: 4, maxBytes: 8, maxWallClockMs: 1000
  }, abort.signal, abort).getReader();
  await expect(reader.read()).rejects.toThrow();
  expect(cancel).toHaveBeenCalledOnce();
  expect(abort.signal.aborted).toBe(true);
  reader.releaseLock();
});
