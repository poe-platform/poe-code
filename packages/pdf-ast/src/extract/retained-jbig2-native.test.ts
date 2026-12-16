import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosArray, cosDict, cosName, cosNull, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDecodedImage } from "./retained-decoded-image.js";
import { decodeJbig2ToRgba, extractDocumentImagesSteps } from "./images.js";

const encoded = new Uint8Array(readFileSync(new URL("../fixtures/jbig2-generic-stream.bin", import.meta.url)));
// ISO/IEC 14492 symbol dictionary: Huffman + refinement, template 1, zero
// exported/new symbols. Its empty payload needs no pixel decoding for export.
const globals = Uint8Array.of(0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 10, 0x10, 3, 0, 0, 0, 0, 0, 0, 0, 0);

it.each([false, true])("retains JBIG2 native bytes and unsupported refinement globals (wrapped=%s)", async wrapped => {
  const doc = PdfDocument.create(), page = doc.addPage([64, 32]);
  const parameters = cosDict({ JBIG2Globals: doc.cos.allocateObject(cosStream(globals)) });
  const image = doc.cos.allocateObject(cosStream(wrapped ? new TextEncoder().encode(Buffer.from(encoded).toString("hex") + ">") : encoded, {
    compress: false, dict: cosDict({ Subtype: cosName("Image"), Width: cosNumber(64), Height: cosNumber(32),
      ColorSpace: cosName("DeviceGray"), BitsPerComponent: cosNumber(1),
      Filter: wrapped ? cosArray([cosName("ASCIIHexDecode"), cosName("JBIG2Decode")]) : cosName("JBIG2Decode"),
      DecodeParms: wrapped ? cosArray([cosNull(), parameters]) : parameters }),
  }));
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Im: image }));
  page.setRawContentStream("q 64 0 0 32 0 0 cm /Im Do Q");
  const extraction = extractDocumentImagesSteps(doc.cos, { separateMasks: true });
  let next = extraction.next(); while (!next.done) next = extraction.next();
  expect(next.value).toHaveLength(1);
  expect(next.value[0]!.rawEncodedBytes).toEqual(encoded);
  expect(next.value[0]!.jbig2GlobalsBytes).toEqual(globals);
  const buffered = next.value[0]!;
  expect(() => buffered.bitmap.data).toThrow("refinement with Huffman is not supported");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", doc.save());
  const source = await PdfFileSource.open(fs, "/in.pdf");
  const storage = { fs, directory: "/scratch" };
  const retained = await PdfRetainedDocument.open(source, storage);
  try {
    for await (const occurrence of retained.images()) {
      const decoded = await PdfRetainedDecodedImage.open(retained, occurrence, storage, { applyMasks: false });
      try {
        expect([decoded.width, decoded.height, decoded.bitsPerComponent, decoded.encoding]).toEqual([64, 32, 1, "jbig2"]);
        expect(decoded.nativeByteLength).toBe(encoded.length);
        expect(decoded.globalsByteLength).toBe(globals.length);
        for (const [kind, expected] of [["image", encoded], ["globals", globals]] as const) {
          const bytes: number[] = [];
          for await (const chunk of decoded.nativeContents(kind)) bytes.push(...chunk);
          expect(bytes).toEqual([...expected]);
        }
        // Actual pixel requests retain the decoder's capability error.
        await expect(decoded.rows().next()).rejects.toThrow("refinement with Huffman is not supported");
      } finally { await decoded.close(); }
    }
  } finally { await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  await fs.destroy();
});

it("still decodes supported JBIG2 pixels on demand", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([64, 32]);
  const image = doc.cos.allocateObject(cosStream(encoded, { compress: false, dict: cosDict({
    Subtype: cosName("Image"), Width: cosNumber(64), Height: cosNumber(32),
    ColorSpace: cosName("DeviceGray"), BitsPerComponent: cosNumber(1), Filter: cosName("JBIG2Decode"),
  }) }));
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Im: image })); page.setRawContentStream("/Im Do");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", doc.save());
  const source = await PdfFileSource.open(fs, "/in.pdf"), storage = { fs, directory: "/scratch" };
  const retained = await PdfRetainedDocument.open(source, storage);
  try {
    for await (const occurrence of retained.images()) {
      const decoded = await PdfRetainedDecodedImage.open(retained, occurrence, storage, { applyMasks: false });
      try {
        const pixels: number[] = [];
        for await (const row of decoded.rows()) pixels.push(...row);
        expect(pixels).toEqual([...decodeJbig2ToRgba(encoded, 64, 32)]);
      } finally { await decoded.close(); }
    }
  } finally { await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  await fs.destroy();
});
