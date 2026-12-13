import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfObjectIndex } from "./object-index.js";

it("admits index construction before consuming entries and releases failed reservations", async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(0);
  let pulled = false;
  function* entries() { pulled = true; yield { objectNumber: 1, type: "uncompressed" as const, offset: 12 }; }
  await expect(PdfObjectIndex.build(entries(), { fs, directory: "/", memoryBudget })).rejects.toThrow("PDF working-memory");
  expect(pulled).toBe(false);
  expect(memoryBudget.liveBytes).toBe(0);
  await fs.destroy();
});

it("charges live index caches across indexes and releases them on close", async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(4096);
  const storage = { fs, directory: "/", memoryBudget };
  const options = { chunkBytes: 32, cacheBytes: 32, runEntries: 2 };
  const entries = Array.from({ length: 40 }, (_, i) => ({ objectNumber: i + 1, type: "uncompressed" as const, offset: i * 10 }));
  const first = await PdfObjectIndex.build(entries, storage, options);
  expect((await first.get(27))?.offset).toBe(260);
  expect(memoryBudget.liveBytes).toBeGreaterThan(0);
  const retained = memoryBudget.liveBytes, release = memoryBudget.reserve(4096 - retained);
  await expect(PdfObjectIndex.build(entries, storage, options)).rejects.toThrow("PDF working-memory");
  expect(memoryBudget.liveBytes).toBe(4096);
  release();
  const second = await PdfObjectIndex.build(entries, storage, options);
  expect((await second.get(40))?.offset).toBe(390);
  await first.close(); await second.close();
  expect(memoryBudget.liveBytes).toBe(0);
  await fs.destroy();
});
