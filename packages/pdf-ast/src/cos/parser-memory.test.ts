import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource } from "../source.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { parseCosRangeObject, parseCosRangeValue } from "./range-parser.js";
import { CosRangeLexer } from "./lexer.js";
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

it.each([false, true])("retires parser windows while retaining returned ASTs (object=%s)", async object => {
  const fs = createMemoryFuseFileSystem();
  const text = object ? "1 0 obj true endobj " : "true ";
  await writeFuseFile(fs, "/value", new TextEncoder().encode(text.padEnd(65536, " ")));
  const memoryBudget = new PdfMemoryBudget(1048576);
  const source = await PdfFileSource.open(fs, "/value", { memoryBudget });
  try {
    const values = [];
    for (let i = 0; i < 100; i++) values.push(object ? await parseCosRangeObject(source, 0) : await parseCosRangeValue(source, 0));
    expect(values).toHaveLength(100);
    expect(values.every(result => result.value?.kind === "boolean")).toBe(true);
    expect(memoryBudget.liveBytes).toBeGreaterThan(65536);
    expect(memoryBudget.liveBytes).toBeLessThan(262144);
  } finally { await source.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("shares live lexer windows with the parent and releases them independently", async () => {
  const parent = new PdfMemoryBudget(8192);
  const memoryBudget = new PdfMemoryBudget(1048576, parent);
  const bytes = new TextEncoder().encode("true ".padEnd(65536, " "));
  const source = { size: bytes.length, chunkBytes: 65536, memoryBudget,
    async read(at: number, length: number) { return bytes.slice(at, at + length); } };
  const first = new CosRangeLexer(source), second = new CosRangeLexer(source), third = new CosRangeLexer(source);
  try {
    await first.nextToken();
    expect(parent.liveBytes).toBe(4096);
    await second.nextToken();
    expect(parent.liveBytes).toBe(8192);
    await expect(third.nextToken()).rejects.toMatchObject({ code: "E_LIMIT" });
    first.close();
    expect(parent.liveBytes).toBe(4096);
    await third.nextToken();
    expect(parent.liveBytes).toBe(8192);
  } finally { first.close(); second.close(); third.close(); }
  expect(parent.liveBytes).toBe(0);
});

it.each([false, true])("retires scratch after parser failure (cancel=%s)", async cancel => {
  const memoryBudget = new PdfMemoryBudget(1048576), controller = new AbortController();
  const reason = new Error("read stopped");
  const source = { size: 65536, chunkBytes: 65536, memoryBudget,
    async read() { if (cancel) controller.abort(reason); else throw reason; return new Uint8Array(4096); } };
  await expect(parseCosRangeValue(source, 0, { signal: controller.signal })).rejects.toBe(reason);
  expect(memoryBudget.liveBytes).toBe(0);
});

it("retires compact-number scratch while preserving returned spellings", async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(1048576);
  await writeFuseFile(fs, "/value", new TextEncoder().encode("[" + "123 ".repeat(1000) + "]"));
  const source = await PdfFileSource.open(fs, "/value", { memoryBudget });
  try {
    const { value } = await parseCosRangeValue(source, 0, { compactNumbers: true });
    expect(value?.kind).toBe("array");
    if (value?.kind === "array") expect(value.items).toHaveLength(1000);
    expect(memoryBudget.liveBytes).toBeGreaterThan(256000);
    expect(memoryBudget.liveBytes).toBeLessThan(524288);
  } finally { await source.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});
