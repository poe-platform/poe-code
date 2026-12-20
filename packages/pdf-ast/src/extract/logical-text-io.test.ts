import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { trackAnonymousFiles } from "../../testing/fuse.js";
import { PdfDocument } from "../document.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";

it("keeps logical links near glyphs under a finite shared memory budget", async () => {
  const input = PdfDocument.create();
  const line = "Ordinary Helvetica text with several useful words.";
  for (let i = 0; i < 2; i++) {
    const page = input.addPage();
    for (let row = 0; row < 10; row++) page.drawText(line, { x: 30, y: 750 - row * 14, size: 10, font: "Helvetica" });
  }
  const bytes = input.save(), fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", bytes);
  await writeFuseFile(fs, "/output.txt", new TextEncoder().encode("KEEP"));
  const live = trackAnonymousFiles(fs), memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024);
  const storage = { fs, directory: "/scratch", memoryBudget };
  let reads = 0, writes = 0;
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = (...args) => { if (args[3] === 16384) reads++; return read(...args); };
  fs.write = (...args) => { if (args[3].length === 16384) writes++; return write(...args); };
  const source = await PdfFileSource.open(fs, "/input.pdf", { memoryBudget });
  try {
    const document = await PdfRetainedDocument.open(source, storage);
    try {
      let pages = 0;
      for await (const page of document.pages()) {
        let text = "";
        for await (const chunk of page.streamLogicalText(storage)) text += new TextDecoder().decode(chunk);
        expect(text).toBe(Array(10).fill(line).join("\n"));
        pages++;
      }
      expect(pages).toBe(2);
    } finally { await document.close(); }
  } finally { await source.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
  expect(live.size).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  expect(await readFuseFile(fs, "/input.pdf")).toEqual(bytes);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/output.txt"))).toBe("KEEP");
  await fs.destroy();
  // Hierarchy output and duplicate lookups still cause misses. Reject the extra
  // source/link round trips for each of the 980 glyphs, not all backing reads.
  expect(reads).toBeLessThan(3500);
  expect(writes).toBeLessThan(2000);
});
