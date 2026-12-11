import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";
import { decodePng } from "./raster.js";

// Parent RGBA hashes at 120 DPI; native references generated with:
// mutool draw -q -r 120 -o <name>-mupdf.png <name>.pdf
test.each([
  { name: "index-text-40", hash: "221984e9971c12d13354751686239422ed495c89251b2cdd61d520cf74acc6c2", reads: 3000, bytes: 50_000_000, writes: 11_000_000, difference: 1.3 },
  { name: "irs-w8ben", hash: "e18469d3c63eb370df4addef76d4e69163371f63674bebbc4218644b87a774b7", reads: 15000, bytes: 250_000_000, writes: 55_000_000, difference: 3.2 }
])("bounds retained paint traffic for $name", async limits => {
  const { name } = limits;
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", readFileSync(new URL(`../fixtures/${name}.pdf`, import.meta.url)));
  let reads = 0, readBytes = 0, writeBytes = 0;
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = async (...args) => {
    reads++; readBytes += args[3];
    // Stop a replay amplification regression before it becomes a timeout.
    if (reads > limits.reads || readBytes > limits.bytes) throw new Error("Excessive retained paint reads");
    return read(...args);
  };
  fs.write = async (...args) => { writeBytes += args[3].length; return write(...args); };
  const signal = AbortSignal.timeout(30000), storage = { fs, directory: "/scratch" };
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal }, 4);
  const source = await PdfFileSource.open(fs, "/input.pdf");
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    const page = (await document.pages().next()).value!;
    const image = await renderRetainedPagePixels(page, storage, { dpi: 120, imageStorage: backing, signal });
    const chunks = [];
    for await (const chunk of image.pixels) chunks.push(chunk);
    const pixels = Buffer.concat(chunks);
    const reference = decodePng(readFileSync(new URL(`../fixtures/${name}-mupdf.png`, import.meta.url)));
    expect([image.width, image.height]).toEqual([reference.width, reference.height]);
    let difference = 0;
    for (let i = 0; i < pixels.length; i++) difference += Math.abs(pixels[i]! - reference.data[i]!);
    expect(createHash("sha256").update(pixels).digest("hex")).toBe(limits.hash);
    expect(difference / pixels.length).toBeLessThan(limits.difference);
    expect(reads).toBeLessThan(limits.reads);
    expect(readBytes).toBeLessThan(limits.bytes);
    expect(writeBytes).toBeLessThan(limits.writes);
  } finally {
    await backing.close(); await document.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }
});
