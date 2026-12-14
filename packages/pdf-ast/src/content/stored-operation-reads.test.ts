import { expect, it } from "vitest";
import type { PdfPaintOperation, PdfPixelStorage } from "../ast.js";
import { readStoredOperations, StoredOperationsWriter } from "./stored-operations.js";

it("replays small paints with at most one bounded record read each", async () => {
  const bytes = new Uint8Array(65536), borrowed = new Uint8Array(4096);
  let end = 0, reads = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const position = end; end += length; return position; },
    async write(position, value) { bytes.set(value, position); },
    async read(position, length) {
      expect(length).toBeLessThanOrEqual(borrowed.length);
      expect(position + length).toBeLessThanOrEqual(end);
      reads++;
      borrowed.set(bytes.subarray(position, position + length));
      return borrowed.subarray(0, length);
    }
  };
  const operation: PdfPaintOperation = { kind: "path", value: {
    segments: [{ kind: "rect", x: 0, y: 0, width: 2, height: 2 }],
    strokeWidth: 0, fillColor: { r: 0.25, g: 0.5, b: 0.75 }
  } };
  const writer = new StoredOperationsWriter(storage);
  for (let i = 0; i < 64; i++) await writer.append(operation);
  for await (const paint of readStoredOperations(writer.snapshot())) expect(paint).toEqual(operation);
  // One index page; each paint's header and payload need at most one read.
  expect(reads).toBeLessThanOrEqual(65);
});

it.each([4000, 4063, 4064, 4080, 8192])("streams a %i-byte paint without losing its following index entry", async length => {
  const bytes = new Uint8Array(65536), borrowed = new Uint8Array(4096);
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(size) { const position = end; end += size; return position; },
    async write(position, value) { expect(value.length).toBeLessThanOrEqual(4096); bytes.set(value, position); },
    async read(position, size) {
      expect(size).toBeLessThanOrEqual(4096);
      borrowed.set(bytes.subarray(position, position + size));
      return borrowed.subarray(0, size);
    }
  };
  const writer = new StoredOperationsWriter(storage);
  const operation: PdfPaintOperation = { kind: "image", value: {
    name: "sample", width: 1, height: 1, colorSpace: "DeviceRGB", bitsPerComponent: 8,
    matrix: [1, 0, 0, 1, 0, 0], decodedRgba: Uint8Array.from({ length }, (_, i) => i % 251)
  } };
  await writer.append(operation);
  const snapshot = writer.snapshot();
  for (let i = 0; i < 100; i++) await writer.append({ kind: "path", value: { segments: [], strokeWidth: i } });
  expect((await readStoredOperations(snapshot).next()).value).toEqual(operation);
  let count = 0;
  for await (const paint of readStoredOperations(writer.snapshot())) {
    expect(paint).toEqual(count === 0 ? operation : { kind: "path", value: { segments: [], strokeWidth: count - 1 } });
    // The next storage read reuses scratch while the yielded paint remains owned.
    await storage.read(0, 16);
    count++;
  }
  expect(count).toBe(101);
});
