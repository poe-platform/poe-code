import { expect, it } from "vitest";
import type { PdfPaintOperation, PdfPixelStorage } from "../ast.js";
import { readStoredOperations, StoredOperationsWriter } from "./stored-operations.js";

it("replays adjacent paints in bounded batches while consumers reuse borrowed storage", async () => {
  const bytes = new Uint8Array(65536), borrowed = new Uint8Array(4096);
  let end = 0, reads = 0, largest = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async write(at, value) { bytes.set(value, at); },
    async read(at, length) {
      reads++; largest = Math.max(largest, length);
      borrowed.fill(0); borrowed.set(bytes.subarray(at, at + length));
      return borrowed.subarray(0, length);
    }
  };
  const writer = new StoredOperationsWriter(storage);
  const paints: PdfPaintOperation[] = Array.from({ length: 120 }, (_, i) => ({
    kind: "path", value: { segments: [], strokeWidth: i, fillColor: { r: 1, g: 0, b: 0 } }
  }));
  for (const paint of paints) await writer.append(paint);
  let count = 0, replayReads = 0;
  for await (const paint of readStoredOperations(writer.snapshot())) {
    expect(paint).toEqual(paints[count++]);
    replayReads += reads; reads = 0;
    // Raster replay reads path blocks between paints using the same capability.
    await storage.read(0, 4096); reads = 0;
  }
  expect(count).toBe(paints.length);
  expect(largest).toBeLessThanOrEqual(4096);
  expect(replayReads).toBeLessThan(12);
});

it.each([false, true])("keeps the abort reason after a batch read (truncated: %s)", async truncated => {
  const bytes = new Uint8Array(65536);
  let end = 0;
  const controller = new AbortController(), reason = new Error("cancel paint batch");
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async write(at, value) { bytes.set(value, at); },
    async read(at, length) { return bytes.subarray(at, at + length); }
  };
  const writer = new StoredOperationsWriter(storage);
  for (let i = 0; i < 8; i++) await writer.append({ kind: "path", value: { segments: [], strokeWidth: i } });
  const source = readStoredOperations(writer.snapshot(), controller.signal);
  expect((await source.next()).value?.value).toHaveProperty("strokeWidth", 0);
  const read = storage.read;
  storage.read = async (at, length) => {
    const result = await read(at, length);
    controller.abort(reason);
    return truncated ? result.subarray(1) : result;
  };
  await expect(source.next()).rejects.toBe(reason);
});

it("retains a batch across deep-record fallback and checks aborts between its paints", async () => {
  const bytes = new Uint8Array(65536), borrowed = new Uint8Array(4096);
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async write(at, value) { bytes.set(value, at); },
    async read(at, length) { borrowed.fill(0); borrowed.set(bytes.subarray(at, at + length)); return borrowed.subarray(0, length); }
  };
  let nested: unknown = 42;
  for (let i = 0; i < 40; i++) nested = [nested];
  const operation = { kind: "path" as const, value: { segments: [], strokeWidth: 1 }, nested };
  const writer = new StoredOperationsWriter(storage);
  for (let i = 0; i < 5; i++) await writer.append(operation);
  const controller = new AbortController(), reason = new Error("stop between paints");
  const source = readStoredOperations(writer.snapshot(), controller.signal);
  for (let i = 0; i < 4; i++) expect((await source.next()).value).toEqual(operation);
  controller.abort(reason);
  await expect(source.next()).rejects.toBe(reason);
});

it("stops batches at off-window paints without reading their payloads", async () => {
  const bytes = new Uint8Array(65536);
  let end = 0, readBytes = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async write(at, value) { bytes.set(value, at); },
    async read(at, length) { readBytes += length; return bytes.subarray(at, at + length); }
  };
  const writer = new StoredOperationsWriter(storage);
  const paint = (x: number): PdfPaintOperation => ({ kind: "path", value: {
    segments: [{ kind: "rect", x, y: 0, width: 2, height: 2 }],
    strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
  } });
  const outside = paint(100), inside = paint(1);
  await writer.append(outside);
  const outsideBytes = end - 4096;
  for (let i = 0; i < 12; i++) await writer.append(i % 3 === 0 ? outside : inside);
  for await (const value of readStoredOperations(writer.snapshot())) expect(value.kind).toBe("path");
  const fullBytes = readBytes; readBytes = 0;
  let count = 0;
  for await (const value of readStoredOperations(writer.snapshot(), undefined, [0, 0, 10, 10])) {
    expect(value).toEqual(inside); count++;
  }
  expect(count).toBe(8);
  expect(readBytes).toBe(fullBytes - outsideBytes * 5);
});

it.each(["short", "failure", "malformed"])("preserves %s batch diagnostics without exposing invalid paints", async mode => {
  const bytes = new Uint8Array(65536), positions: number[] = [];
  let end = 0;
  const failure = new Error("backing unavailable");
  const storage: PdfPixelStorage = {
    allocate(length) {
      const at = end; end += length;
      if (length !== 4096) positions.push(at);
      return at;
    },
    async write(at, value) { bytes.set(value, at); },
    async read(at, length) { return bytes.subarray(at, at + length); }
  };
  const writer = new StoredOperationsWriter(storage);
  for (let i = 0; i < 5; i++) await writer.append({ kind: "path", value: { segments: [], strokeWidth: i } });
  if (mode === "malformed") bytes[positions[3]! + 16] = 127; // Invalid capture tag in a later paint.
  const source = readStoredOperations(writer.snapshot());
  expect((await source.next()).value?.value).toHaveProperty("strokeWidth", 0);
  const read = storage.read;
  storage.read = async (at, length) => {
    if (mode === "failure") throw failure;
    const result = await read(at, length);
    return mode === "short" ? result.subarray(0, result.length - 1) : result;
  };
  if (mode === "malformed") {
    // Reading ahead must not decode later records or reorder their diagnostics.
    for (let i = 1; i < 3; i++) expect((await source.next()).value?.value).toHaveProperty("strokeWidth", i);
    await expect(source.next()).rejects.toThrow("Invalid capture tag");
  } else if (mode === "failure") await expect(source.next()).rejects.toBe(failure);
  else await expect(source.next()).rejects.toThrow("Incomplete capture record");
});
