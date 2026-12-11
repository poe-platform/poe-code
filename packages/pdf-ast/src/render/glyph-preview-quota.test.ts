import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, createQuotaFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

// RGBA hashes from the original renderer with a diagnostic 128 MiB cap.
// Production and regression checks retain the existing 50 MiB per-file quota.
it.each([
  { name: "text-outlines-7000", dpi: 8, hash: "049efe3cfd95862bbc75a75b13a842e7b873ac9bea321529872a89430b09508f",
    peak: 20 * 1024 * 1024, reads: 46000, readBytes: 750_000_000, writes: 23000, writeBytes: 380_000_000 },
  { name: "text-outlines-7000", dpi: 72, hash: "650ed9e65ea47047c7994f4bdd62070a05861302bbb03c28b0bd29acd01ec227",
    peak: 20 * 1024 * 1024, reads: 49000, readBytes: 800_000_000, writes: 23000, writeBytes: 380_000_000 },
  { name: "senate-expenditures", dpi: 72, hash: "afed282338c528ffc82b0e682cda39596a42b6eebab2bc504a413a779e25b476",
    peak: 24 * 1024 * 1024, reads: 12000, readBytes: 350_000_000, writes: 2600, writeBytes: 45_000_000 },
  { name: "irs-p17-2025-page72", dpi: 72, hash: "468d7b0abeb4e6b5ad54d3aba9b891cbca56f7bb09a85918e275db3c5612a28c",
    peak: 28 * 1024 * 1024, reads: 56000, readBytes: 920_000_000, writes: 24000, writeBytes: 400_000_000 },
])("renders $name at $dpi DPI within the existing scratch quota", async limits => {
  const { name, dpi } = limits;
  const memory = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(memory, { maxOpenFiles: 32, maxFileBytes: 50 * 1024 * 1024 });
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", readFileSync(new URL(`../fixtures/${name}.pdf`, import.meta.url)));
  const stats = { peak: 0, reads: 0, readBytes: 0, writes: 0, writeBytes: 0 };
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = async (...args) => {
    const bytes = await read(...args);
    stats.reads++; stats.readBytes += bytes.length;
    if (stats.reads > limits.reads || stats.readBytes > limits.readBytes) throw new Error("Excessive glyph preview reads");
    return bytes;
  };
  fs.write = async (...args) => {
    const count = await write(...args);
    stats.peak = Math.max(stats.peak, Number(args[2]) + count);
    stats.writes++; stats.writeBytes += count;
    return count;
  };
  const signal = AbortSignal.timeout(25000), storage = { fs, directory: "/scratch" };
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal }, 4);
  const source = await PdfFileSource.open(fs, "/input");
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    const page = (await document.pages().next()).value!;
    const image = await renderRetainedPagePixels(page, storage, { dpi, imageStorage: backing, signal });
    const hash = createHash("sha256");
    let length = 0;
    for await (const chunk of image.pixels) { hash.update(chunk); length += chunk.length; }
    expect(length).toBe(image.width * image.height * 4);
    expect(hash.digest("hex")).toBe(limits.hash);
    expect(stats.peak).toBeLessThan(limits.peak);
    expect(stats.reads).toBeLessThan(limits.reads);
    expect(stats.readBytes).toBeLessThan(limits.readBytes);
    expect(stats.writes).toBeLessThan(limits.writes);
    expect(stats.writeBytes).toBeLessThan(limits.writeBytes);
  } finally {
    await backing.close(); await document.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy(); await memory.destroy();
  }
});
