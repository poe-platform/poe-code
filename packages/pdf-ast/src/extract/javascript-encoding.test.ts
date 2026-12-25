import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosDict, cosName, cosStream, cosString, dictSet } from "../ast.js";
import { encodeFlate } from "../cos/filters.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";

// Recorded Poppler 26.12.0 output: PDF 1.7 unmarked bytes use PDFDocEncoding.
const cases = [
  ["ASCII", new TextEncoder().encode('var audit = "ASCII";'), 'var audit = "ASCII";'],
  ["PDFDocEncoding", Uint8Array.from('var audit = "Café";', char => char.charCodeAt(0)), 'var audit = "Café";'],
  ["UTF-16BE", cosString('var audit = "Café 東京 😀";').bytes, 'var audit = "Café 東京 😀";'],
  ["unmarked UTF-8", new TextEncoder().encode('var audit = "Café";'), 'var audit = "CafÃ©";'],
] as const;

for (const [encoding, bytes, expected] of cases) for (const carrier of ["string", "stream", "flate"]) {
  it(`decodes ${encoding} ${carrier} script contents as bounded UTF-8`, async () => {
    const original = PdfDocument.create(); original.addPage();
    const script = carrier === "string" ? cosString(bytes) : original.cos.allocateObject(cosStream(
      cosDict(carrier === "flate" ? { Filter: cosName("FlateDecode") } : {}),
      carrier === "flate" ? encodeFlate(bytes) : bytes,
    ));
    dictSet(original.cos.resolveDict(original.cos.rootRef)!, "OpenAction", cosDict({ S: cosName("JavaScript"), JS: script }));
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", original.save());
    const source = await PdfFileSource.open(fs, "/in.pdf");
    const document = await PdfRetainedDocument.open(source, { fs, directory: "/scratch" }, { chunkBytes: 64 });
    try {
      const decode = vi.spyOn(document.objects, "decodeStream");
      const scripts = document.javaScripts();
      const entry = (await scripts.next()).value!;
      expect(decode).not.toHaveBeenCalled();
      let text = "";
      for await (const chunk of entry.contents()) {
        expect(chunk.length).toBeLessThanOrEqual(64);
        text += new TextDecoder("utf-8", { fatal: true }).decode(chunk);
      }
      expect(new TextEncoder().encode(text)).toEqual(new TextEncoder().encode(expected));
      expect((await scripts.next()).done).toBe(true);
    } finally { await document.close(); await source.close(); }
  });
}

it("preserves split BOMs, code units and supplementary characters under backpressure", async () => {
  const original = PdfDocument.create(); original.addPage();
  dictSet(original.cos.resolveDict(original.cos.rootRef)!, "OpenAction", cosDict({
    S: cosName("JavaScript"), JS: original.cos.allocateObject(cosStream(new Uint8Array())),
  }));
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", original.save());
  const source = await PdfFileSource.open(fs, "/in.pdf");
  const document = await PdfRetainedDocument.open(source, { fs, directory: "/scratch" }, { chunkBytes: 64 });
  try {
    for (const bytes of [cosString("😀東京é").bytes, new Uint8Array([239, 187, 191, ...new TextEncoder().encode("😀東京é")])]) {
      let pulls = 0, closed = false;
      vi.spyOn(document.objects, "decodeStream").mockImplementation(async function* () {
        try { for (const byte of bytes) { pulls++; yield new Uint8Array([byte]); } }
        finally { closed = true; }
      });
      const scripts = document.javaScripts(); const entry = (await scripts.next()).value!;
      expect(pulls).toBe(0);
      let text = "";
      for await (const chunk of entry.contents()) {
        expect(chunk.length).toBeLessThanOrEqual(64);
        text += new TextDecoder("utf-8", { fatal: true }).decode(chunk);
        const before = pulls; await Promise.resolve(); expect(pulls).toBe(before);
      }
      expect(text).toBe("😀東京é"); expect(closed).toBe(true);
      await scripts.return();
    }
  } finally { await document.close(); await source.close(); }
});
