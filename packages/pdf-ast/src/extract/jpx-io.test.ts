import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfFileSource } from "../source.js";
import { PdfRetainedJpx } from "./retained-jpx.js";

// Lossless hash: native OpenJPEG. Lossy hash: the original buffered PDF.js decoder.
it.each([
  { name: "invoice-lossless.j2k", width: 800, height: 320, hash: "5ad244fad9070850df54c72eaa5b16e1661f590b08c6f7beaa6be4333aca9d25" },
  { name: "rgb-wavelet-lossy.j2k", width: 129, height: 73, hash: "fea5dafb84e1d03b6f9e373d81aece4905f85eea03f44595fd8047fcc8eb1a32" }
])("decodes $name with bounded backing I/O and unchanged pixels", async ({ name, width, height, hash: expectedHash }) => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
  const input = await PdfFileSource.open(fs, "/input");
  const io = { reads: 0, readBytes: 0, writes: 0, writeBytes: 0 };
  const backing = new PagedStorage({
    fs: {
      ...fs,
      async read(...args) {
        const bytes = await fs.read(...args);
        io.reads++; io.readBytes += bytes.length;
        return bytes;
      },
      async write(...args) {
        io.writes++; io.writeBytes += args[3].length;
        return fs.write!(...args);
      }
    },
    cwd: "/scratch", env: {}, signal: new AbortController().signal
  }, 2);
  try {
    const image = await PdfRetainedJpx.open(input, { coefficientStorage: backing, maxWorkingBytes: 512 * 1024 });
    try {
      expect([image.width, image.height]).toEqual([width, height]);
      const hash = createHash("sha256");
      for await (const row of image.rows()) hash.update(row);
      expect(hash.digest("hex")).toBe(expectedHash);
    } finally { image.close(); }
    await backing.close();
    expect(io.reads).toBeLessThan(9000);
    expect(io.writes).toBeLessThan(4500);
    expect(io.readBytes).toBeLessThan(140 * 1024 * 1024);
    expect(io.writeBytes).toBeLessThan(70 * 1024 * 1024);
  } finally {
    await input.close(); await backing.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }
});
