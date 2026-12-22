import { expect, it, vi } from "vitest";
import { createEngine, type Codec } from "./index.js";

const operation = { signal: new AbortController().signal };
it("routes package replacement through the selected codec without importing or exporting a workbook", async () => {
  const read = vi.fn(async () => ({ sheets: [] })), write = vi.fn(async () => new Uint8Array());
  const codec: Codec = { id: "package", description: "package", extensions: [], read, write,
    probeContent: () => true, replaceText: vi.fn(async (bytes, replacement) => {
      expect([...bytes]).toEqual([1, 2]); expect(replacement).toEqual({ search: "Name", replacement: "Reviewer" });
      return Uint8Array.of(3, 4, 5);
    }) };
  const sink = { write: vi.fn(async () => {}) }, engine = createEngine({ codecs: [codec] });
  try {
    const result = await engine.replaceText({ input: { kind: "stream", source: [Uint8Array.of(1), Uint8Array.of(2)] },
      destination: { kind: "stream", sink }, search: "Name", replacement: "Reviewer" }, operation);
    expect(result.usage).toEqual({ inputBytes: 2, outputBytes: 3 });
    expect(sink.write).toHaveBeenCalledWith(Uint8Array.of(3, 4, 5));
    expect(read).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
  } finally { await engine.dispose(); }
});

it("bounds input and output, refuses unsupported formats and never writes on failure", async () => {
  for (const mode of ["input", "output", "unsupported", "cancel"] as const) {
    const sink = { write: vi.fn(async () => {}) };
    const engine = createEngine({ limits: { inputBytes: mode === "input" ? 0 : 10, outputBytes: mode === "output" ? 0 : 10 },
      codecs: [{ id: "package", description: "package", extensions: [], async read() { return { sheets: [] }; },
        ...(mode === "unsupported" ? {} : { async replaceText() { return Uint8Array.of(1); } }) }] });
    try {
      await expect(engine.replaceText({ input: { kind: "range", source: { size: 1, async read() { return Uint8Array.of(1); } } },
        destination: { kind: "stream", sink }, importType: "package", search: "Name", replacement: "Reviewer" },
      mode === "cancel" ? { signal: AbortSignal.abort(new Error("cancel")) } : operation)).rejects.toThrow();
      expect(sink.write).not.toHaveBeenCalled();
    } finally { await engine.dispose(); }
  }
});
