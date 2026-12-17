import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet, type PdfCosStream } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, qpdfCommands } from "../../src/index.js";

test("published qpdf optimizes images and controls Flate strength through Shell", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    const document = PdfDocument.create(), page = document.addPage([129, 129]);
    const pixels = Uint8Array.from({ length: 129 * 129 * 3 }, (_, index) => Math.floor(index / 3) % 251);
    const image = document.cos.allocateObject(cosStream(pixels, { dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(129), Height: cosNumber(129), BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceRGB") }) }));
    dictSet(page.dict, "Resources", cosDict({ XObject: cosDict({ Im: image }) }));
    page.setRawContentStream("q 129 0 0 129 0 0 cm /Im Do Q");
    const input = document.save(); await writeFuseFile(fs, "/input.pdf", input);
    const images: PdfCosStream[] = [];
    for (const [name, flags] of [["jpeg", "--optimize-images"], ["small", "--optimize-images --oi-min-width=129"], ["fast", "--compression-level=1"], ["best", "--compression-level=9"]]) {
      const result = await shell.exec(`qpdf /input.pdf ${flags} /${name}.pdf`);
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, "");
      const output = PdfDocument.load(await readFuseFile(fs, `/${name}.pdf`));
      assert.equal(output.getPageCount(), 1);
      const stream = [...output.cos.objects.values()].map(object => object.value).find(value => {
        if (value.kind !== "stream") return false;
        const subtype = dictGet(value.dict, "Subtype"); return subtype?.kind === "name" && subtype.decoded === "Image";
      });
      assert.ok(stream?.kind === "stream"); images.push(stream);
    }
    const jpegFilter = dictGet(images[0]!.dict, "Filter"), smallFilter = dictGet(images[1]!.dict, "Filter");
    assert.ok(jpegFilter?.kind === "name" && jpegFilter.decoded === "DCTDecode");
    assert.ok(smallFilter?.kind === "name" && smallFilter.decoded === "FlateDecode");
    assert.ok(images[0]!.rawBytes.length < pixels.length);
    assert.ok(images[3]!.rawBytes.length < images[2]!.rawBytes.length);
    assert.deepEqual(PdfDocument.create().cos.decodeStream(images[2]!), pixels);
    assert.deepEqual(PdfDocument.create().cos.decodeStream(images[3]!), pixels);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
