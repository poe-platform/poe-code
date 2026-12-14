import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfObjectIndex } from "./object-index.js";

it("searches resident object numbers without decoding unrelated entry payloads", async () => {
  const fs = createMemoryFuseFileSystem();
  const entries = Array.from({ length: 128 }, (_, i) => ({
    objectNumber: i * 2, type: "compressed" as const, objectStreamNumber: 512, indexInStream: i
  }));
  const index = await PdfObjectIndex.build(entries, { fs, directory: "/" });
  try {
    await index.get(0);
    const read = vi.spyOn(DataView.prototype, "getFloat64");
    let values: unknown[], reads: number;
    try {
      values = [await index.get(0), await index.get(126), await index.get(254), await index.get(125)];
      reads = read.mock.calls.length;
    } finally { read.mockRestore(); }
    expect(values).toEqual([entries[0], entries[63], entries[127], undefined]);
    expect(reads).toBeLessThan(50);
  } finally { await index.close(); await fs.destroy(); }
});
