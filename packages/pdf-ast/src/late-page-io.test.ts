import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { trackAnonymousFiles } from "../testing/fuse.js";
import { PdfDocument } from "./document.js";
import { PdfFileSource } from "./source.js";
import { PdfRetainedDocument } from "./retained-document.js";
import { PdfObjectIndex } from "./cos/object-index.js";

it("batches large cross-reference sort runs without per-record backing I/O", async () => {
  for (const count of [8192, 16384, 32768]) {
    const fs = createMemoryFuseFileSystem();
    const live = trackAnonymousFiles(fs);
    let reads = 0, writes = 0, attributes = 0;
    let readBytes = 0, writtenBytes = 0;
    const read = fs.read.bind(fs), write = fs.write!.bind(fs), getattr = fs.getattr.bind(fs);
    fs.read = (...args) => { reads++; readBytes += args[3]; return read(...args); };
    fs.write = (...args) => { writes++; writtenBytes += args[3].length; return write(...args); };
    fs.getattr = (...args) => { attributes++; return getattr(...args); };
    function* entries() {
      for (let objectNumber = count; objectNumber > 0; objectNumber--) {
        yield { objectNumber, type: "uncompressed" as const, offset: objectNumber * 100 };
      }
    }
    try {
      const index = await PdfObjectIndex.build(entries(), { fs, directory: "/" });
      try {
        expect(index.size).toBe(count);
        for (const objectNumber of [1, count / 2, count]) {
          expect(await index.get(objectNumber)).toMatchObject({ offset: objectNumber * 100 });
        }
        // Allow merge growth and lookup overhead, but reject 4 KiB staging:
        // a 32,768-entry table must not require over a thousand round trips.
        expect(writes).toBeLessThanOrEqual(count / 256);
        expect(reads).toBeLessThanOrEqual(count / 256);
        expect(attributes).toBeLessThanOrEqual(count / 64);
        expect(readBytes).toBeLessThanOrEqual(count * 32 * 8);
        expect(writtenBytes).toBeLessThanOrEqual(count * 32 * 8);
      } finally { await index.close(); }
      expect(live.size).toBe(0);
    } finally { await fs.destroy?.(); }
  }
});

it("bounds metadata discovery and late-page I/O as unrelated pages grow", async () => {
  const measurements = [];
  for (const count of [32, 64, 126]) {
    const input = PdfDocument.create();
    input.setTitle("Last-page addresses");
    for (let i = 0; i < count; i++) input.addPage().drawText(
      i === count - 1 ? "Austin 73301-0002" : `Unrelated page ${i + 1}`, { x: 20, y: 30 });
    const bytes = input.save();
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", bytes);
    const live = trackAnonymousFiles(fs);
    const stats = { reads: 0, writes: 0, getattr: 0 };
    const read = fs.read.bind(fs), write = fs.write!.bind(fs), getattr = fs.getattr.bind(fs);
    fs.read = (...args) => { stats.reads++; return read(...args); };
    fs.write = (...args) => { stats.writes++; return write(...args); };
    fs.getattr = (...args) => { stats.getattr++; return getattr(...args); };
    const storage = { fs, directory: "/scratch" };
    try {
      // Separate opens match metadata discovery followed by a requested-page command.
      for (const operation of ["info", "text"]) {
        const source = await PdfFileSource.open(fs, "/input.pdf");
        try {
          const document = await PdfRetainedDocument.open(source, storage);
          try {
            expect(await document.info()).toMatchObject({ Title: "Last-page addresses" });
            let pages = 0, text = "";
            for await (const page of document.pages()) {
              pages++;
              if (operation === "text" && page.index === count - 1) {
                for await (const chunk of page.streamLogicalText(storage)) text += new TextDecoder().decode(chunk);
              }
            }
            expect(pages).toBe(count);
            if (operation === "text") expect(text.trim()).toBe("Austin 73301-0002");
          } finally { await document.close(); }
        } finally { await source.close(); }
        expect(live.size).toBe(0);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      }
      measurements.push({ pages: count, ...stats });
      expect(await readFuseFile(fs, "/input.pdf")).toEqual(bytes);
    } finally { await fs.destroy?.(); }
  }
  for (const { pages, ...stats } of measurements) {
    expect(stats.reads).toBeLessThan(pages / 2);
    expect(stats.writes).toBeLessThan(pages / 2);
    expect(stats.getattr).toBeLessThan(pages * 4);
  }
});
