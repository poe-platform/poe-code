import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

// Exact Quartz input SHA-256: 2507a2f18f2de8cbd738d1e6b718a4cf719096ae647238cf8fe381e4470d08d1.
// The established 120-DPI RGBA reference is retained below; optimization must
// preserve it rather than approving a different image because it is faster.
it.each([false, true])("preserves W-9 pixels with bounded backing traffic (repaired=%s)", async repaired => {
  const original = readFileSync(new URL("../fixtures/quartz-w9.pdf", import.meta.url));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", repaired ? PdfDocument.load(original).save() : original);
  let written = 0;
  const write = fs.write!.bind(fs);
  fs.write = (...args) => { written += args[3].length; return write(...args); };
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const document = await PdfRetainedDocument.open(source, storage);
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal });
  try {
    const page = (await document.pages().next()).value!;
    const image = await renderRetainedPagePixels(page, storage, { dpiX: 120, dpiY: 120, thinLineMode: "none", splashImageSampling: true, tileSize: 256, imageStorage: backing });
    expect([image.width, image.height]).toEqual([1020, 1320]);
    const hash = createHash("sha256");
    for await (const bytes of image.pixels) hash.update(bytes);
    expect(hash.digest("hex")).toBe("a80e9f653b55fc164598483b4487ca081f17c224ee3b5f542ff0faeccc3ab9f4");
    expect(written).toBeLessThan(14_000_000);
  } finally {
    await backing.close(); await document.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }
});
