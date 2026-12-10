import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";
import { cosDict, cosName, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";

it.each(["Helvetica", "Times-Roman", "Courier"])("uses built-in StandardEncoding for %s text, outlines and advances", async fontName => {
  const doc = PdfDocument.create(), page = doc.addPage([180, 60]);
  const font = cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName(fontName) });
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: font }) }));
  page.setRawContentStream("BT /F 20 Tf 10 30 Td <c1c241> Tj ET");
  const implicit = page.evaluateDisplayList();
  expect(implicit.glyphs.map(g => g.unicode).join("")).toBe("`´A");
  expect(implicit.glyphs[2]!.matrix[4]).toBeCloseTo(10 + 40 * (fontName === "Courier" ? 0.6 : 0.333));
  expect(page.extractText().trim()).toBe("`´A");
  const pixels = page.renderToBitmap({ scale: 1 });
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const backing = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal });
  const retained = await PdfRetainedDocument.open(source, storage);
  try {
    const retainedPage = (await retained.pages().next()).value!;
    let text = "";
    for await (const part of retainedPage.streamLayoutText(storage, { imageStorage: backing })) text += new TextDecoder().decode(part);
    expect(text.trim()).toBe("`´A");
    const image = await renderRetainedPagePixels(retainedPage, storage, { scale: 1, imageStorage: backing });
    const chunks = [];
    for await (const chunk of image.pixels) chunks.push(chunk.slice());
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(pixels.data);
  } finally {
    await retained.close(); await backing.close(); await source.close();
  }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  dictSet(font, "Encoding", cosName("StandardEncoding"));
  expect(page.evaluateDisplayList().glyphs).toEqual(implicit.glyphs);
  expect(page.renderToBitmap({ scale: 1 }).data).toEqual(pixels.data);
  dictSet(font, "Encoding", cosName("WinAnsiEncoding"));
  expect(page.evaluateDisplayList().glyphs.map(g => g.unicode).join("")).toBe("ÁÂA");
  expect(page.renderToBitmap({ scale: 1 }).data).not.toEqual(pixels.data);
});
