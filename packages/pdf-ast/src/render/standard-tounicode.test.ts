import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

it.each(["WinAnsiEncoding", "Differences", "implicit"])("separates %s standard-font shapes from ToUnicode labels", async encoding => {
  const doc = PdfDocument.create(), page = doc.addPage([180, 50]);
  const font = cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"),
    FirstChar: cosNumber(0), Widths: cosArray(Array.from({ length: 256 }, () => cosNumber(600))) });
  if (encoding !== "implicit") dictSet(font, "Encoding", encoding === "Differences"
    ? cosDict({ BaseEncoding: cosName("WinAnsiEncoding"), Differences: cosArray([cosNumber(65), cosName("Z")]) })
    : cosName(encoding));
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: font }) }));
  page.setRawContentStream("BT /F 14 Tf 10 20 Td <414243559b58c1c27071> Tj ET");
  const reference = page.renderToBitmap({ scale: 1 });
  const originalGlyphs = page.evaluateDisplayList().glyphs;
  expect(originalGlyphs.map(g => g.unicode).join("")).toBe(encoding === "Differences" ? "ZBCU›XÁÂpq" : encoding === "implicit" ? "ABCUX`´pq" : "ABCU›XÁÂpq");
  expect(reference.data.some(value => value !== 255)).toBe(true);
  for (const firstLabel of ["00f3", "005a"]) {
    dictSet(font, "ToUnicode", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
      `1 begincodespacerange <00> <ff> endcodespacerange 10 beginbfchar
      <41> <${firstLabel}> <42> <00ba> <43> <20ac> <55> <00ed> <9b> <00ba>
      <58> <0058> <c1> <0041> <c2> <0042> <70> <00e9> <71> <00ea> endbfchar`
    ))));
    const expected = `${firstLabel === "00f3" ? "ó" : "Z"}º€íºXABéê`;
    expect(page.extractText().trim()).toBe(expected);
    const glyphs = page.evaluateDisplayList().glyphs;
    expect(glyphs.map(g => g.matrix)).toEqual(originalGlyphs.map(g => g.matrix));
    expect(glyphs.at(-1)!.matrix[4]).toBeCloseTo(85.6);
    expect(page.renderToBitmap({ scale: 1 }).data).toEqual(reference.data);

    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
    const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
    const backing = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal });
    const retained = await PdfRetainedDocument.open(source, storage);
    try {
      const retainedPage = (await retained.pages().next()).value!;
      let text = "";
      for await (const part of retainedPage.streamLayoutText(storage, { imageStorage: backing })) text += new TextDecoder().decode(part);
      expect(text.trim()).toBe(expected);
      const image = await renderRetainedPagePixels(retainedPage, storage, { scale: 1, imageStorage: backing });
      const chunks = [];
      for await (const chunk of image.pixels) chunks.push(chunk.slice());
      expect(new Uint8Array(Buffer.concat(chunks))).toEqual(reference.data);
    } finally {
      await retained.close(); await backing.close(); await source.close();
    }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
});
