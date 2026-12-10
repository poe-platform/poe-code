import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfFileSource } from "../source.js";
import { PdfObjectIndex } from "./object-index.js";
import { PdfObjectReader, openPdfObjectReader } from "./object-reader.js";
import { scanCosRangeObjects } from "./range-repair.js";

afterEach(() => vi.unstubAllGlobals());

for (const mode of ["object", "xref", "repair"] as const) {
  it(`${mode} accepts large values by default and enforces caller budgets`, async () => {
    // Yield scheduling is covered separately; avoid thousands of real timers.
    vi.stubGlobal("setTimeout", (callback: () => void) => { callback(); return 0; });
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const array = `[${"0 ".repeat(65538)}]`;
    const object = `1 0 obj << /Nums ${array} >> endobj\n`;
    const prefix = "%PDF-1.7\n" + object;
    const text = mode === "xref" ? prefix + `xref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer << /Size 2 /Root 1 0 R /Nums ${array} >>\nstartxref\n${prefix.length}\n%%EOF` : prefix;
    await writeFuseFile(fs, "/input", new TextEncoder().encode(text));
    const source = await PdfFileSource.open(fs, "/input");
    const storage = { fs: fs, directory: "/scratch" };
    async function read(maxNodes?: number) {
      const options = maxNodes === undefined ? {} : { maxNodes };
      if (mode === "repair") {
        let count = 0;
        for await (const event of scanCosRangeObjects(source, options)) if (event.kind === "object") count++;
        expect(count).toBe(1);
      } else if (mode === "xref") {
        const opened = await openPdfObjectReader(source, storage, options);
        await opened.close();
      } else {
        const index = await PdfObjectIndex.build([{ objectNumber: 1, type: "uncompressed", offset: 9 }], storage);
        const reader = new PdfObjectReader(source, index, storage, options);
        try { expect((await reader.get(1))?.value.kind).toBe("dict"); }
        finally { await reader.close(); await index.close(); }
      }
    }
    try {
      await expect(read(65536)).rejects.toThrow("node limit");
      await read();
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { await source.close(); }
  });
}

it.each([
  ["token", "(" + "x".repeat(1048577) + ")", { maxTokenBytes: 1048576 }],
  ["depth", "[".repeat(101) + "0" + "]".repeat(101), { maxRecursionDepth: 100 }],
] as const)("accepts values beyond the former %s default but respects explicit limits", async (_kind, value, budget) => {
  vi.stubGlobal("setTimeout", (callback: () => void) => { callback(); return 0; });
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", new TextEncoder().encode(`1 0 obj ${value} endobj`));
  const source = await PdfFileSource.open(fs, "/input"), storage = { fs: fs, directory: "/scratch" };
  const index = await PdfObjectIndex.build([{ objectNumber: 1, type: "uncompressed", offset: 0 }], storage);
  try {
    for (const options of [budget, {}]) {
      const reader = new PdfObjectReader(source, index, storage, options);
      try {
        if (options === budget) await expect(reader.get(1)).rejects.toMatchObject({ code: "E_LIMIT" });
        else expect(await reader.get(1)).toBeDefined();
      } finally { await reader.close(); }
    }
  } finally { await index.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
