import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosHexString, cosName, cosNumber, cosStream, dictGet, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

const fixture = PdfDocument.load(readFileSync(new URL("../fixtures/pdfjs-transparency_group.pdf", import.meta.url)));
const stream = [...fixture.cos.objects.values()].map(object => object.value).find(node => node.kind === "stream" && dictGet(node.dict, "N"));
if (stream?.kind !== "stream") throw new Error("Missing ICC fixture");
const profile = fixture.cos.decodeStream(stream);

for (const bits of [4, 8, 16]) for (const indexed of [false, true]) for (const mode of ["icc", "device", "invalid", "filter"]) {
  if ((indexed && bits !== 8) || (bits === 4 && mode !== "icc")) continue;
  it(`color manages ${indexed ? "indexed" : "direct"} image samples (${mode}, ${bits} bit) in buffered and retained rendering`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([2, 2]);
    const icc = doc.cos.allocateObject(cosStream(cosDict({ N: cosNumber(3), ...(mode === "filter" ? { Filter: cosName("Unsupported") } : {}) }), mode === "invalid" ? new Uint8Array([1]) : profile));
    const base = mode === "device" ? cosName("DeviceRGB") : cosArray([cosName("ICCBased"), icc]);
    const samples = new Uint8Array([204, 153, 51]);
    const image = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(1), Height: cosNumber(1), BitsPerComponent: cosNumber(indexed ? 8 : bits), ColorSpace: indexed ? cosArray([cosName("Indexed"), base, cosNumber(0), cosHexString(samples)]) : base }), indexed ? new Uint8Array([0]) : bits === 4 ? new Uint8Array([0xc9, 0x30]) : bits === 16 ? new Uint8Array([204, 204, 153, 153, 51, 51]) : samples));
    dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ Image: image }) }));
    page.setRawContentStream(new TextEncoder().encode("q 2 0 0 2 0 0 cm /Image Do Q"));
    // LittleCMS Adobe RGB -> sRGB reference; controls retain device sample values.
    const expected = mode === "icc" ? [221, 154, 34] : [204, 153, 51];
    const buffered = page.renderToBitmap({ scale: 1 }).data;
    expected.forEach((value, index) => expect(Math.abs(buffered[index]! - value)).toBeLessThanOrEqual(1));
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
    const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
    const retained = await PdfRetainedDocument.open(source, storage);
    try {
      const page = (await retained.pages().next()).value!;
      const image = await renderRetainedPagePixels(page, storage, { scale: 1 });
      const chunks = []; for await (const chunk of image.pixels) chunks.push(chunk.slice());
      expect(new Uint8Array(Buffer.concat(chunks))).toEqual(buffered);
    } finally { await retained.close(); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
