import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource } from "../source.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { parseCosRangeValue } from "./range-parser.js";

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
