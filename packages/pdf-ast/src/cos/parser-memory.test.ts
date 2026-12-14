import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource } from "../source.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { parseCosRangeValue } from "./range-parser.js";
import { parseCosDocument } from "./parser.js";
import { serializeCosDocument } from "./writer.js";
import { cosArray, cosDict, cosName, cosNumber, cosRef, cosStream } from "../ast.js";
import { encodeFlate } from "./filters.js";

it.each([`[${"0 ".repeat(1000)}]`, `/${"longname".repeat(1000)}`])("admits parser nodes and token growth before allocation", async value => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/value", new TextEncoder().encode(value));
  for (const maximum of [16384, 1048576]) {
    const memoryBudget = new PdfMemoryBudget(maximum);
    const source = await PdfFileSource.open(fs, "/value", { chunkBytes: 16, memoryBudget });
    try {
      if (maximum === 16384) await expect(parseCosRangeValue(source, 0)).rejects.toThrow("working-memory");
      else {
        const parsed = await parseCosRangeValue(source, 0);
        if (parsed.value?.kind === "array") expect(parsed.value.items).toHaveLength(1000);
        else expect(parsed.value).toMatchObject({ kind: "name", decoded: value.slice(1) });
        expect(memoryBudget.liveBytes).toBeGreaterThan(1000);
      }
    } finally { await source.close(); }
    expect(memoryBudget.liveBytes).toBe(0);
  }
  await fs.destroy();
});

it("applies the same admission to buffered parser trees", () => {
  const bytes = serializeCosDocument({ objects: [{ objectNumber: 1, generationNumber: 0,
    value: cosDict({ Type: cosName("Catalog"), Payload: cosArray(Array.from({ length: 1000 }, () => cosNumber(0))) }) }], rootRef: cosRef(1) });
  for (const maximum of [16384, 1048576]) {
    const memoryBudget = new PdfMemoryBudget(maximum);
    try {
      if (maximum === 16384) expect(() => parseCosDocument(bytes, { memoryBudget })).toThrow("working-memory");
      else expect(parseCosDocument(bytes, { memoryBudget }).getObject(1)?.kind).toBe("dict");
    } finally { memoryBudget.close(); }
    expect(memoryBudget.liveBytes).toBe(0);
  }
});

it("does not recover past a host memory refusal", () => {
  const bytes = serializeCosDocument({ objects: [{ objectNumber: 1, generationNumber: 0,
    value: cosDict({ Type: cosName("Catalog") }) }], rootRef: cosRef(1) });
  const memoryBudget = new PdfMemoryBudget(Infinity, { reserve() { throw new Error("host refused memory"); } });
  expect(() => parseCosDocument(bytes, { memoryBudget, recovery: "repair" })).toThrow("host refused memory");
  expect(memoryBudget.liveBytes).toBe(0);
});

it("bounds buffered stream expansion before growing decoded buffers", () => {
  const payload = new Uint8Array(262144).fill(37);
  const bytes = serializeCosDocument({ objects: [
    { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog") }) },
    { objectNumber: 2, generationNumber: 0, value: cosStream(encodeFlate(payload), { dict: cosDict({ Filter: cosName("FlateDecode") }), compress: false }) },
  ], rootRef: cosRef(1) });
  for (const maximum of [196608, 4194304]) {
    const memoryBudget = new PdfMemoryBudget(maximum);
    try {
      const document = parseCosDocument(bytes, { memoryBudget });
      if (maximum === 196608) expect(() => document.getDecodedStream(2)).toThrow("working-memory");
      else expect(document.getDecodedStream(2)).toEqual(payload);
    } finally { memoryBudget.close(); }
    expect(memoryBudget.liveBytes).toBe(0);
  }
});
