import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderDisplayListToBitmap } from "./raster.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

const fixture = readFileSync(new URL("../fixtures/type3-text-rendering-modes.pdf", import.meta.url));

async function render(document: PdfDocument, pageIndex: number, retained: boolean) {
  if (!retained) return renderDisplayListToBitmap(document.getPage(pageIndex).evaluateDisplayList(), { scale: 1 });
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", document.save());
  const storage = { fs, directory: "/scratch" };
  const source = await PdfFileSource.open(fs, "/input.pdf");
  const opened = await PdfRetainedDocument.open(source, storage);
  const imageStorage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  try {
    for await (const page of opened.pages()) {
      if (pageIndex-- !== 0) continue;
      const image = await renderRetainedPagePixels(page, storage, { scale: 1, tileSize: 64, imageStorage });
      const chunks = [];
      for await (const chunk of image.pixels) chunks.push(chunk.slice());
      return { width: image.width, data: new Uint8Array(Buffer.concat(chunks)) };
    }
    throw new Error("Missing fixture page");
  } finally {
    await imageStorage.close();
    await opened.close();
    await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }
}

function pixel(image: { width: number; data: Uint8Array | Uint8ClampedArray }, x: number, y: number) {
  const offset = (y * image.width + x) * 4;
  return [...image.data.slice(offset, offset + 3)];
}

function blocks(content: string, charProc: string) {
  const doc = PdfDocument.create(), page = doc.addPage([60, 40]);
  const nums = (...values: number[]) => cosArray(values.map(n => cosNumber(n)));
  dictSet(page.getResourcesDict(), "Font", cosDict({
    Outline: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }),
    Blocks: cosDict({
      Type: cosName("Font"), Subtype: cosName("Type3"), FontBBox: nums(0, 0, 100, 100),
      FontMatrix: nums(0.01, 0, 0, 0.01, 0, 0), FirstChar: cosNumber(65), LastChar: cosNumber(65), Widths: nums(100),
      Encoding: cosDict({ Differences: cosArray([cosNumber(65), cosName("A")]) }),
      CharProcs: cosDict({ A: doc.cos.allocateObject(cosStream(new TextEncoder().encode(charProc))) }),
    }),
  }));
  page.setRawContentStream(content);
  return doc;
}

for (const retained of [false, true]) {
  for (const [kind, offset] of [["d0", 0], ["d1", 8]] as const) {
    it.each([0, 1, 2, 3, 4, 5, 6, 7])(`preserves Type3 ${kind} paint and later graphics in Tr%i (retained=${retained})`, async mode => {
      const image = await render(PdfDocument.load(fixture), offset + mode, retained);
      // PDF 32000-1 §9.3.6: only Tr3 affects Type3. Recorded Poppler samples agree
      // in every mode; MuPDF agrees except for suppressing glyphs in Tr7.
      const colors = kind === "d0" ? [[255, 0, 0], [255, 0, 0], [255, 0, 0]] : [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
      for (let i = 0; i < 3; i++) expect(pixel(image, 35 + i * 75, 75)).toEqual(mode === 3 ? [204, 153, 51] : colors[i]);
      expect(pixel(image, 120, 130)).toEqual([0, 255, 255]);
    });
  }

  it.each([false, true])(`preserves outline clipping in mixed-font text objects, Type3 first=%s (retained=${retained})`, async type3First => {
    const outline = "/Outline 20 Tf 1 0 0 1 5 5 Tm (H) Tj";
    const type3 = "/Blocks 20 Tf 1 0 0 1 30 5 Tm (A) Tj";
    const doc = blocks(`q BT 7 Tr ${type3First ? `${type3} ${outline}` : `${outline} ${type3}`} ET 0 0 1 rg 0 0 60 40 re f Q 0 1 1 rg 0 35 60 5 re f`, "100 0 d0 1 0 0 rg 0 0 100 100 re f");
    const image = await render(doc, 0, retained);
    expect(pixel(image, 7, 25)).toEqual([0, 0, 255]);
    expect(pixel(image, 0, 25)).toEqual([255, 255, 255]);
    expect(pixel(image, 35, 25)).toEqual([255, 0, 0]);
    expect(pixel(image, 0, 0)).toEqual([0, 255, 255]);
  });

  it(`keeps CharProc clips local, advances invisible text, and restores q/Q (retained=${retained})`, async () => {
    const doc = blocks("q 0 1 0 rg BT /Blocks 10 Tf 5 5 Td 3 Tr (A) Tj 7 Tr (AA) Tj ET Q BT /Blocks 10 Tf 35 5 Td (A) Tj ET 0 1 1 rg 0 35 60 5 re f",
      "100 0 d0 0 0 50 100 re W n 0 0 100 100 re f");
    const image = await render(doc, 0, retained);
    expect(pixel(image, 7, 30)).toEqual([255, 255, 255]);
    for (const x of [17, 27]) expect(pixel(image, x, 30)).toEqual([0, 255, 0]);
    for (const x of [22, 32, 42]) expect(pixel(image, x, 30)).toEqual([255, 255, 255]);
    expect(pixel(image, 37, 30)).toEqual([0, 0, 0]);
    expect(pixel(image, 0, 0)).toEqual([0, 255, 255]);
  });
}
