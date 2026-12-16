import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfFileSource } from "../source.js";
import { decodeJpxToRgba } from "./images.js";
import { PdfRetainedJpx } from "./retained-jpx.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/jpx-coding-styles/${name}.j2k`, import.meta.url)));

it.each([0, 1, 4, 8, 16, 63].flatMap(mode => ["buffered", "retained", "paged"].map(route => ({ mode, route }))))(
  "decodes OpenJPEG coding style $mode through $route across quality layers",
  async ({ mode, route }) => {
    const bytes = fixture(`gray-mode-${mode}`);
    const expected = Uint8Array.from({ length: 19 * 13 * 4 }, (_, at) => {
      const pixel = Math.floor(at / 4), x = pixel % 19, y = Math.floor(pixel / 19);
      return at % 4 === 3 ? 255 : (x * 37 + y * 53 + x * y * 7) % 256;
    });
    if (route === "buffered") {
      expect(decodeJpxToRgba(bytes)).toEqual(expected);
      return;
    }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", bytes);
    const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 31, cacheBytes: 62 });
    const storage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
    try {
      const image = await PdfRetainedJpx.open(source, route === "paged" ? { coefficientStorage: storage } : {});
      try {
        const actual: number[] = [];
        for await (const row of image.rows()) actual.push(...row);
        expect(new Uint8Array(actual)).toEqual(expected);
      } finally { image.close(); }
    } finally {
      await source.close();
      await storage.close();
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      await fs.destroy?.();
    }
  }
);

it("extracts CMYK ink rows from a codestream with unassociated alpha", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", fixture("cmyka"));
  const source = await PdfFileSource.open(fs, "/input");
  try {
    const image = await PdfRetainedJpx.open(source, { alpha: true });
    try {
      expect(image.color).toEqual({ colorSpace: "cmyk", components: 4 });
      let y = 0;
      for await (const row of image.rows(true)) {
        expect(row).toEqual(Uint8Array.from({ length: 16 }, (_, at) =>
          (Math.floor(at / 4) * 37 + y * 53 + (at % 4) * 29) % 256));
        y++;
      }
      expect(y).toBe(3);
    } finally { image.close(); }
  } finally { await source.close(); await fs.destroy?.(); }
});
