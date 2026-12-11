import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";

it("extracts the Quartz W-9 with bounded glyph-store I/O and identical text", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", readFileSync(new URL("../fixtures/quartz-w9.pdf", import.meta.url)));
  let reads = 0, writes = 0;
  const operations = new Map<Parameters<typeof fs.read>[0], number>();
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = (...args) => { reads++; operations.set(args[0], (operations.get(args[0]) ?? 0) + 1); return read(...args); };
  fs.write = (...args) => { writes++; operations.set(args[0], (operations.get(args[0]) ?? 0) + 1); return write(...args); };
  const source = await PdfFileSource.open(fs, "/input");
  const storage = { fs, directory: "/scratch" };
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    const page = (await document.pages().next()).value!;
    const hash = createHash("sha256");
    for await (const chunk of page.streamLayoutText(storage)) hash.update(chunk);
    expect(hash.digest("hex")).toBe("4d2e9041d343ed5c5571dfb0096d36b4a63c790d7cf8712160eaa0df43ec67ea");
    expect(reads + writes).toBeLessThan(2000);
    expect(Math.max(...operations.values())).toBeLessThan(1500);
  } finally {
    await document.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }
});
