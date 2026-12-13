import { expect, it } from "vitest";
import type { PdfPixelStorage } from "../ast.js";
import { readStoredOperations, StoredOperationsWriter } from "./stored-operations.js";

it("reuses the completed record scratch for index writes across capture blocks", async () => {
  const bytes = new Uint8Array(65536), buffers = new Set<ArrayBufferLike>();
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async read(at, length) { return bytes.subarray(at, at + length); },
    async write(at, value) {
      buffers.add(value.buffer);
      // The writer must wait for the borrowed view before reusing its scratch.
      await Promise.resolve();
      bytes.set(value, at);
    }
  };
  const writer = new StoredOperationsWriter(storage);
  for (let i = 0; i < 120; i++) await writer.append({ kind: "path", value: {
    segments: [], strokeWidth: i, fillColor: { r: 1, g: 0, b: 0 }
  } });
  const widths = [];
  for await (const operation of readStoredOperations(writer.snapshot())) {
    if (operation.kind !== "path") throw new Error("Expected path");
    widths.push(operation.value.strokeWidth);
  }
  expect(widths).toEqual(Array.from({ length: 120 }, (_, i) => i));
  expect(buffers.size).toBe(1);
});
