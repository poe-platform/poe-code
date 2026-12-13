import { expect, it, vi } from "vitest";
import type { PdfPixelStorage } from "../ast.js";
import { StoredOperationsWriter, readStoredOperations } from "./stored-operations.js";

it("skips complete off-window index blocks before inspecting their entries", async () => {
  const bytes = new Uint8Array(262144);
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async write(at, value) { bytes.set(value, at); },
    async read(at, length) { return bytes.subarray(at, at + length); }
  };
  const writer = new StoredOperationsWriter(storage);
  for (let i = 0; i < 300; i++) await writer.append({ kind: "path", value: {
    segments: [{ kind: "rect", x: 20, y: 20, width: 2, height: 2 }],
    strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
  } });
  const signal = new AbortController().signal;
  const read = vi.spyOn(DataView.prototype, "getFloat64");
  const paints = [];
  try {
    for await (const paint of readStoredOperations(writer.snapshot(), signal, [0, 0, 2, 2])) paints.push(paint);
    expect(paints).toEqual([]);
    expect(read.mock.calls.length).toBeLessThan(150);
  } finally { read.mockRestore(); }
});

it("keeps bounded replay in paint order across borrowed blocks and growing snapshots", async () => {
  const bytes = new Uint8Array(262144), borrowed = new Uint8Array(4096);
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async write(at, value) { bytes.set(value, at); },
    async read(at, length) { borrowed.set(bytes.subarray(at, at + length)); return borrowed.subarray(0, length); }
  };
  const writer = new StoredOperationsWriter(storage), snapshots = [], operations = [];
  for (let i = 0; i < 310; i++) {
    const operation = { kind: "path" as const, value: {
      segments: [{ kind: "rect" as const, x: i % 3 === 0 ? 2 : 20, y: 0, width: 2, height: 2 }],
      strokeWidth: i, fillColor: { r: 1, g: 0, b: 0 },
      ...(i % 17 === 0 ? { strokeColor: { r: 0, g: 0, b: 0 } } : {})
    } };
    await writer.append(operation); operations.push(operation);
    if ([50, 100, 101, 102, 200, 310].includes(i + 1)) snapshots.push(writer.snapshot());
  }
  for (const snapshot of snapshots) {
    const selected = [];
    for await (const operation of readStoredOperations(snapshot, undefined, [0, 0, 2, 2])) selected.push(operation);
    // Touching bounds are inclusive; strokes stay conservative even off-window.
    expect(selected).toEqual(operations.slice(0, snapshot.count).filter((_, i) => i % 3 === 0 || i % 17 === 0));
  }
});

it.each([false, true])("preserves an abort after a borrowed index read (truncated=%s)", async truncated => {
  const bytes = new Uint8Array(262144), controller = new AbortController(), reason = new Error("stop index replay");
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async write(at, value) { bytes.set(value, at); },
    async read(at, length) {
      controller.abort(reason);
      return bytes.subarray(at, at + length - (truncated ? 1 : 0));
    }
  };
  const writer = new StoredOperationsWriter(storage);
  for (let i = 0; i < 103; i++) await writer.append({ kind: "path", value: {
    segments: [{ kind: "rect", x: 0, y: 0, width: 2, height: 2 }],
    strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
  } });
  await expect(readStoredOperations(writer.snapshot(), controller.signal, [0, 0, 2, 2]).next()).rejects.toBe(reason);
});
