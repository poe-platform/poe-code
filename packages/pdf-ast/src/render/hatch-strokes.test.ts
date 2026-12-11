import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { decodePng } from "./raster.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";
import * as stroke from "./stroke.js";

test("renders filled and stroked Matplotlib dots without rebuilding outlines for every scanline", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", readFileSync(new URL("../fixtures/matplotlib-hatch-dots.pdf", import.meta.url)));
  const storage = { fs, directory: "/scratch" }, signal = AbortSignal.timeout(10000);
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal }, 4);
  const source = await PdfFileSource.open(fs, "/input.pdf");
  const document = await PdfRetainedDocument.open(source, storage);
  // Backing capabilities may recycle reads. Nested raster traversals must own
  // their cached bytes, and every request must fit SafeFS's 16 KiB read bound.
  const read = backing.read.bind(backing), borrowed = new Uint8Array(16384);
  const reads = vi.spyOn(backing, "read").mockImplementation(async (at, length) => {
    expect(length).toBeLessThanOrEqual(borrowed.length);
    borrowed.set(await read(at, length));
    return borrowed.subarray(0, length);
  });
  const original = stroke.strokeOutlinePoints;
  let outlines = 0;
  const outline = vi.spyOn(stroke, "strokeOutlinePoints").mockImplementation(function* (...args) {
    // Deterministic work guard: fail promptly instead of waiting for a CPU timeout.
    if (++outlines > 128) throw new Error("Repeated compound stroke expansion");
    yield* original(...args);
  });
  try {
    const page = (await document.pages().next()).value!;
    const image = await renderRetainedPagePixels(page, storage, { dpi: 144, imageStorage: backing, signal });
    const chunks = [];
    for await (const chunk of image.pixels) chunks.push(chunk);
    const pixels = Buffer.concat(chunks);
    // MuPDF reference at 144 DPI. Compare the complete clipped pattern;
    // a fill-only rendering loses the dark stroke rings and fails this check.
    const reference = decodePng(readFileSync(new URL("../fixtures/matplotlib-hatch-dots-mupdf.png", import.meta.url)));
    expect([image.width, image.height]).toEqual([reference.width, reference.height]);
    let difference = 0;
    for (let i = 0; i < pixels.length; i++) difference += Math.abs(pixels[i]! - reference.data[i]!);
    expect(difference / pixels.length).toBeLessThan(0.5);
    expect(outlines).toBeLessThanOrEqual(128);
  } finally {
    outline.mockRestore(); reads.mockRestore();
    await backing.close(); await document.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }
});


test("cancels while replaying spilled hatch edges and releases staged files", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", readFileSync(new URL("../fixtures/matplotlib-hatch-dots.pdf", import.meta.url)));
  const storage = { fs, directory: "/scratch" }, controller = new AbortController();
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: controller.signal }, 1);
  const source = await PdfFileSource.open(fs, "/input.pdf");
  const document = await PdfRetainedDocument.open(source, storage);
  const reason = new Error("stop during edge replay"), read = backing.read.bind(backing);
  const reads = vi.spyOn(backing, "read").mockImplementation(async (at, length) => {
    const bytes = await read(at, length);
    if (length === 16384) controller.abort(reason);
    return bytes;
  });
  try {
    const page = (await document.pages().next()).value!;
    const image = await renderRetainedPagePixels(page, storage, { dpi: 144, imageStorage: backing, signal: controller.signal });
    await expect(image.pixels[Symbol.asyncIterator]().next()).rejects.toBe(reason);
    expect(controller.signal.aborted).toBe(true);
  } finally {
    reads.mockRestore();
    await backing.close(); await document.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }
});
