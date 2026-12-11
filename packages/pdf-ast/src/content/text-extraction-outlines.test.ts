import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { dictDelete, dictGet, type PdfPlacedGlyph } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { readStoredPath } from "./stored-path.js";

async function evaluate(bytes: Uint8Array, skipGlyphOutlines: boolean) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const source = await PdfFileSource.open(fs, "/input");
  const storage = { fs, directory: "/scratch" };
  const document = await PdfRetainedDocument.open(source, storage);
  const paths = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 4);
  try {
    const page = (await document.pages().next()).value!;
    const glyphs: PdfPlacedGlyph[] = [], outlines = [], clips = [];
    let paintedPaths = 0;
    for await (const { operation } of page.evaluateSteps(storage, { pathStorage: paths, skipGlyphOutlines })) {
      if (operation.kind === "path") paintedPaths++;
      if (operation.kind !== "glyph") continue;
      const { outline, storedClipPaths, ...glyph } = operation.value;
      glyphs.push(glyph);
      if (outline) {
        const segments = [...outline.segments];
        if (outline.storedSegments) for await (const segment of readStoredPath(outline.storedSegments)) segments.push(segment);
        outlines.push(segments);
      }
      clips.push(storedClipPaths?.count ?? 0);
    }
    return { glyphs, outlines, clips, paintedPaths };
  } finally {
    await paths.close(); await document.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
  }
}

it.each([true, false])("preserves embedded advances and bounding boxes with explicit widths=%s", async explicit => {
  const doc = PdfDocument.load(readFileSync(new URL("../fixtures/text-outlines-1000.pdf", import.meta.url)));
  const page = doc.getPage(0);
  const fonts = doc.cos.resolveDict(dictGet(page.getResourcesDict()!, "Font"))!;
  const entry = fonts.entries.find(entry => doc.cos.resolveDict(entry.value)?.entries.some(field => field.key.decoded === "FontDescriptor"))!;
  if (!explicit) for (const key of ["Widths", "FirstChar", "LastChar"]) dictDelete(doc.cos.resolveDict(entry.value)!, key);
  page.setRawContentStream(`BT /${entry.key.decoded} 12 Tf 70 Tz 2 Tc 3 Ts 0 1 -1 0 100 100 Tm (AAA) Tj ET`);
  const bytes = doc.save();
  const painted = await evaluate(bytes, false), text = await evaluate(bytes, true);
  expect(painted.outlines).toHaveLength(3);
  expect(text.outlines).toEqual([]);
  expect(text.glyphs).toEqual(painted.glyphs);
});

it.each([4, 5, 6, 7])("preserves text clipping geometry in rendering mode %i", async mode => {
  const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
  page.drawText("H", { x: 5, y: 5 });
  page.setRawContentStream(`BT /F1 20 Tf ${mode} Tr 5 5 Td (H) Tj ET BT 0 Tr 5 5 Td (H) Tj ET`);
  const painted = await evaluate(doc.save(), false), text = await evaluate(doc.save(), true);
  expect(text.glyphs).toEqual(painted.glyphs);
  expect(text.clips).toEqual([0, 1]);
  expect(text.outlines).toEqual([painted.outlines[0]]);
});

it.each(["pdfjs-simpletype3font", "pdfjs-pattern_text_embedded_font"])("preserves Type3 and pattern text traversal: %s", async fixture => {
  const bytes = readFileSync(new URL(`../fixtures/${fixture}.pdf`, import.meta.url));
  const painted = await evaluate(bytes, false), text = await evaluate(bytes, true);
  expect(text).toEqual(painted);
  expect(text.glyphs.length).toBeGreaterThan(0);
});

it.each(["raw", "layout"] as const)("cleans text extraction backing after early return and cancellation (%s)", async mode => {
  const original = PdfDocument.create(), originalPage = original.addPage();
  for (let row = 0; row < 5; row++) originalPage.drawText("Line of text", { x: 10, y: 100 - row * 12 });
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", original.save());
  const source = await PdfFileSource.open(fs, "/input");
  const storage = { fs, directory: "/scratch" };
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    const page = (await document.pages().next()).value!;
    const before = await readFuseDirectory(fs, "/scratch");
    for (const cancel of [false, true]) {
      const controller = new AbortController(), reason = new Error("stop text extraction");
      const options = { chunkBytes: 32, signal: controller.signal };
      const stream = mode === "raw" ? page.streamRawText(storage, options) : page.streamLayoutText(storage, options);
      expect((await stream.next()).done).toBe(false);
      if (cancel) { controller.abort(reason); await expect(stream.next()).rejects.toBe(reason); }
      else await stream.return();
      expect(await readFuseDirectory(fs, "/scratch")).toEqual(before);
    }
  } finally {
    await document.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
  }
});
