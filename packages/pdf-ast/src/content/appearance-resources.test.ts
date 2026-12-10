import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { renderRetainedPagePixels } from "../render/retained-page-pixels.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";

it("keeps page and successive appearance font and graphics-state names independent", async () => {
  const doc = PdfDocument.create(), page = doc.addPage();
  const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
  const resources = (font: string, alpha: number) => cosDict({
    Font: cosDict({ F1: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName(font) }) }),
    ExtGState: cosDict({ GS: cosDict({ ca: cosNumber(alpha) }) }),
  });
  dictSet(page.pageDict, "Resources", resources("Helvetica", 1));
  const text = new TextEncoder().encode("q /GS gs 0 0 2 2 re f BT /F1 18 Tf 5 5 Td (Test) Tj ET Q");
  dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(text)));
  dictSet(page.pageDict, "Annots", cosArray(["Courier", "Times-Roman", undefined].map((font, i) => cosDict({
    Rect: numbers([0, 40 + i * 40, 100, 70 + i * 40]),
    AP: cosDict({ N: doc.cos.allocateObject(cosStream(cosDict({ BBox: numbers([0, 0, 100, 30]),
      ...(font ? { Resources: resources(font, (i + 1) / 4) } : {}),
    }), text)) }),
  }))));
  const display = page.evaluateDisplayList();
  expect(display.glyphs.map(g => g.fontName)).toEqual([
    ...Array(4).fill("Helvetica"), ...Array(4).fill("Courier"),
    ...Array(4).fill("Times-Roman"), ...Array(4).fill("Helvetica"),
  ]);
  expect(display.paths.map(path => path.fillAlpha)).toEqual([1, 0.25, 0.5, 1]);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
  const source = await PdfFileSource.open(fs, "/input");
  const storage = { fs: fs, directory: "/scratch" };
  const backing = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
  const retained = await PdfRetainedDocument.open(source, storage, {
    valueArrays: { dictionaryStorage: backing, storedDictionaryKeys: ["Font", "ExtGState"], arrayStorage: backing, storedArrayKeys: ["Annots"] },
  });
  try {
    const retainedPage = (await retained.pages().next()).value!;
    const operations = [];
    for await (const event of retainedPage.evaluateSteps(storage)) if (!event.captured) operations.push(event.operation);
    expect(operations).toEqual(display.operations);
    const pixels = await renderRetainedPagePixels(retainedPage, storage, { scale: 0.25, imageStorage: backing });
    const chunks = [];
    for await (const chunk of pixels.pixels) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(page.renderToBitmap({ scale: 0.25 }).data));
  } finally { await retained.close(); await source.close(); await backing.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
