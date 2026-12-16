import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { streamHtmlPageText } from "./html-text-stream.js";

it.each([false, true])("streams styled page markup in XML=%s without collecting line text", async xml => {
  const original = PdfDocument.create(); original.addPage([200, 200]).drawText("Hello & bye", { x: 10, y: 100, size: 12 });
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", original.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    for await (const page of document.pages()) {
      const index = await page.indexText(storage, { mode: "layout", preserveSpaces: true, retainFontNames: true });
      try {
        let result = "";
        for await (const part of streamHtmlPageText(document, page, index, storage, { xml, zoom: 1, height: 200 })) {
          expect(part.length).toBeLessThanOrEqual(16384); result += part; await Promise.resolve();
        }
        expect(result).toContain("Hello &amp; bye");
        if (xml) {
          expect(result).toContain('<fontspec id="0" size="12" family="Helvetica" color="#000000"/>');
          expect(result).toContain('font="0">Hello &amp; bye</text>');
        } else expect(result).toContain('margin:0;" class="ft00">Hello &amp; bye</p>');
      } finally { await index.close(); }
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([false, true])("preserves font styles, zoom, first overlapping link and image order (XML=%s)", async xml => {
  const original = PdfDocument.create(), p = original.addPage([200, 200]);
  p.drawText("Styled", { x: 10, y: 100, size: 12, font: "Helvetica-BoldOblique" });
  const annotation = (uri: string) => cosDict({ Type: cosName("Annot"), Subtype: cosName("Link"), Rect: cosArray([0, 90, 180, 120].map(value => cosNumber(value))), A: cosDict({ S: cosName("URI"), URI: cosString(uri) }) });
  dictSet(p.dict, "Annots", cosArray([annotation("https://example.test/?a=1&b=2"), annotation("ignored")]));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", original.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf"), document = await PdfRetainedDocument.open(source, storage);
  try {
    for await (const page of document.pages()) {
      const index = await page.indexText(storage, { mode: "layout", retainFontNames: true });
      try {
        let result = "";
        for await (const part of streamHtmlPageText(document, page, index, storage, { xml, zoom: 2, height: 200, pageHref: () => { throw new Error("External URI must not be rewritten"); }, images: async function* () { yield "IMAGE\n"; } })) result += part;
        expect(result).toContain('<a href="https://example.test/?a=1&amp;b=2"><b><i>Styled</i></b></a>');
        expect(result).not.toContain("ignored");
        if (xml) {
          expect(result).toContain('id="0" size="24" family="Helvetica"');
          expect(result.split("<fontspec")).toHaveLength(2);
          expect(result.indexOf("IMAGE")).toBeGreaterThan(result.indexOf("<fontspec"));
          expect(result.indexOf("IMAGE")).toBeLessThan(result.indexOf("<text"));
        } else {
          expect(result.indexOf("IMAGE")).toBeGreaterThan(result.indexOf("</style>"));
          expect(result.indexOf("IMAGE")).toBeLessThan(result.indexOf("<p "));
        }
      } finally { await index.close(); }
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([false, true])("bounds long font and line chunks and closes its font index after interrupted output (XML=%s)", async xml => {
  const original = PdfDocument.create(); original.addPage([200, 200]);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", original.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf"), document = await PdfRetainedDocument.open(source, storage);
  try {
    for await (const page of document.pages()) {
      const index = await PdfRawTextIndex.create([{ unicode: "&".repeat(65536), fontName: "BoldItalic".repeat(xml ? 8 : 256), fontSize: 12, charCode: 65,
        bbox: [0, 0, 100, 12], baselineY: 0, advanceWidth: 100, matrix: [1, 0, 0, 1, 0, 0], color: { r: 0, g: 0, b: 0 } }], storage, { retainFontNames: true });
      try {
        const before = (await readFuseDirectory(fs, "/scratch")).sort();
        let count = 0, escaped = 0;
        for await (const part of streamHtmlPageText(document, page, index, storage, { xml, height: 200 })) {
          expect(part.length).toBeLessThanOrEqual(16384); count += part.length;
          if (part.startsWith("&amp;")) escaped += part.length / 5;
          await Promise.resolve();
        }
        expect(count).toBeGreaterThan(300000); expect(escaped).toBe(65536);
        expect((await readFuseDirectory(fs, "/scratch")).sort()).toEqual(before);
        const output = streamHtmlPageText(document, page, index, storage, { xml, height: 200 });
        await output.next(); await output.return();
        expect((await readFuseDirectory(fs, "/scratch")).sort()).toEqual(before);
        const failure = new Error("image failed");
        const failing = streamHtmlPageText(document, page, index, storage, { xml, height: 200, images: async function* () { yield "image started"; throw failure; } });
        await expect((async () => { for await (const ignored of failing) void ignored; })()).rejects.toBe(failure);
        expect((await readFuseDirectory(fs, "/scratch")).sort()).toEqual(before);
      } finally { await index.close(); }
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([false, true])("preserves spaces across stored text chunks (XML=%s)", async xml => {
  const original = PdfDocument.create(); original.addPage([200, 200]);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", original.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const document = await PdfRetainedDocument.open(source, storage);
  const text = "x".repeat(2047) + "     & end";
  try {
    for await (const page of document.pages()) {
      const index = await PdfRawTextIndex.create([{ unicode: text, fontName: "Helvetica", fontSize: 12, charCode: 65,
        bbox: [0, 0, 100, 12], baselineY: 0, advanceWidth: 100, matrix: [1, 0, 0, 1, 0, 0], color: { r: 0, g: 0, b: 0 } }], storage);
      try {
        let result = "";
        for await (const part of streamHtmlPageText(document, page, index, storage, { xml, height: 200 })) result += part;
        expect(result).toContain("x".repeat(2047) + (xml ? "     &amp; end" : " &#160; &#160; &amp; end"));
      } finally { await index.close(); }
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("escapes font names in positioned CSS and scales retained coloured text", async () => {
  const original = PdfDocument.create(); original.addPage([200, 200]);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", original.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf"), document = await PdfRetainedDocument.open(source, storage);
  try {
    for await (const page of document.pages()) {
      const index = await PdfRawTextIndex.create([{ unicode: "Coloured", fontName: 'Odd"\\\n</style><script>bad</script>', fontSize: 12, charCode: 65,
        bbox: [10, 100, 100, 112], baselineY: 100, advanceWidth: 90, matrix: [1, 0, 0, 1, 10, 100], color: { r: 1, g: 0.5, b: 0 } }], storage, { retainFontNames: true });
      try {
        let result = "";
        for await (const part of streamHtmlPageText(document, page, index, storage, { zoom: 2, height: 200, fontFullName: true })) result += part;
        expect(result).toContain('font-size:24px;');
        expect(result).toContain('color:#ff8000;');
        expect(result).toContain('top:176px;left:20px;white-space:pre;');
        expect(result).toContain('font-family:"Odd\\"\\\\\\a \\3c /style>\\3c script>bad\\3c /script>";');
        expect(result.split("</style>")).toHaveLength(2);
        expect(result).not.toContain("<script>");
      } finally { await index.close(); }
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([0, 1, 80])("enumerates %s page links once for many text fragments and cleans up on abort", async count => {
  const original = PdfDocument.create(), p = original.addPage([200, 200]);
  p.drawText("many text fragments sharing annotations", { x: 10, y: 100, size: 12 });
  dictSet(p.dict, "Annots", cosArray(Array.from({ length: count }, (_, i) => cosDict({
    Subtype: cosName("Link"), Rect: cosArray([0, 90, 200, 120].map(value => cosNumber(value))),
    A: cosDict({ S: cosName("URI"), URI: cosString(`https://example.test/${i}${i ? "x".repeat(300) : ""}`) })
  }))));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", original.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    for await (const page of document.pages()) {
      const originalAnnotations = page.annotations.bind(page);
      const annotations = vi.spyOn(page, "annotations");
      const index = await page.indexText(storage, { retainFontNames: true });
      try {
        const before = (await readFuseDirectory(fs, "/scratch")).sort();
        let result = "";
        for await (const part of streamHtmlPageText(document, page, index, storage, { xml: true, height: 200 })) result += part;
        expect(result.includes('<a href="https://example.test/0">')).toBe(count > 0);
        expect(annotations).toHaveBeenCalledTimes(1);
        expect((await readFuseDirectory(fs, "/scratch")).sort()).toEqual(before);
        const stopped = streamHtmlPageText(document, page, index, storage, { xml: true, height: 200 });
        for await (const part of stopped) if (part.startsWith("    <text")) break;
        expect((await readFuseDirectory(fs, "/scratch")).sort()).toEqual(before);
        const controller = new AbortController(), reason = new Error("stop links");
        const output = streamHtmlPageText(document, page, index, storage, { xml: true, height: 200, signal: controller.signal });
        for await (const part of output) {
          if (part.startsWith("    <text")) {
            controller.abort(reason);
            await expect((async () => { for await (const ignored of output) void ignored; })()).rejects.toBe(reason);
            break;
          }
        }
        expect((await readFuseDirectory(fs, "/scratch")).sort()).toEqual(before);
        const building = new AbortController();
        annotations.mockImplementation(async function* () {
          yield* originalAnnotations();
          building.abort(reason);
        });
        const interrupted = streamHtmlPageText(document, page, index, storage, { xml: true, height: 200, signal: building.signal });
        await expect((async () => { for await (const ignored of interrupted) void ignored; })()).rejects.toBe(reason);
        expect((await readFuseDirectory(fs, "/scratch")).sort()).toEqual(before);
      } finally { await index.close(); }
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([false, true].flatMap(named => [undefined, "chapter & 2.html", null].map(href => ({ named, href }))))("resolves direct and named internal link destinations ($named, $href)", async ({ named, href }) => {
  const original = PdfDocument.create(), p = original.addPage([200, 200]), target = original.addPage([200, 200]);
  p.drawText("Jump", { x: 10, y: 100, size: 12 });
  const destination = cosArray([target.ref, cosName("Fit")]);
  dictSet(original.cos.resolveDict(original.cos.rootRef)!, "Dests", cosDict({ target: destination }));
  dictSet(p.dict, "Annots", cosArray([cosDict({ Subtype: cosName("Link"),
    Rect: cosArray([0, 90, 100, 120].map(value => cosNumber(value))),
    ...(named ? { A: cosDict({ S: cosName("GoTo"), D: cosString("target") }) } : { Dest: destination })
  })]));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", original.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    for await (const page of document.pages()) {
      if (page.index) break;
      const index = await page.indexText(storage, { retainFontNames: true });
      try {
        let output = "";
        for await (const part of streamHtmlPageText(document, page, index, storage, { xml: true, height: 200,
          ...(href === undefined ? {} : { pageHref: (number: number) => { expect(number).toBe(2); return href ?? undefined; } }) })) output += part;
        if (href === null) { expect(output).toContain(">Jump</text>"); expect(output).not.toContain("<a href="); }
        else expect(output).toContain(`<a href="${href?.replaceAll("&", "&amp;") ?? "#page2"}">Jump</a>`);
      } finally { await index.close(); }
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([false, true])("streams paragraph lines with noMerge=%s", async noMerge => {
  const original = PdfDocument.create(), p = original.addPage([200, 200]);
  p.drawText("First", { x: 10, y: 160, size: 12 });
  p.drawText("Second", { x: 10, y: 148, size: 12 });
  p.drawText("Separate", { x: 10, y: 100, size: 12 });
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", original.save());
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    for await (const page of document.pages()) {
      const index = await page.indexText(storage, { mode: "logical", preserveSpaces: true, retainFontNames: true });
      try {
        let result = "";
        for await (const part of streamHtmlPageText(document, page, index, storage, { noMerge, zoom: 1.5, height: 200 })) result += part;
        expect(result.split("<p ").length - 1).toBe(noMerge ? 3 : 2);
        expect(result).toContain(noMerge ? "First</p>" : "First<br/>Second</p>");
        expect(result).toContain("Separate</p>");
        if (!noMerge) expect(result).toContain("line-height:18px;");
      } finally { await index.close(); }
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
