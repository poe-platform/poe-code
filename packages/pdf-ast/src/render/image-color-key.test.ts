import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { encodeFlate } from "../cos/filters.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderDisplayListToBitmap, renderOperationStreamWindow } from "./raster.js";

const cases = [
  { name: "RGB inverted Decode", color: "DeviceRGB", samples: [255, 0, 0], mask: [255, 255, 0, 0, 0, 0], decode: [1, 0, 1, 0, 1, 0] },
  { name: "RGB default Decode", color: "DeviceRGB", samples: [255, 0, 0], mask: [255, 255, 0, 0, 0, 0] },
  { name: "RGB no mask", color: "DeviceRGB", samples: [255, 0, 0], decode: [1, 0, 1, 0, 1, 0] },
  { name: "CMYK four-component mask", color: "DeviceCMYK", samples: [255, 0, 0, 0], mask: [255, 255, 0, 0, 0, 0, 0, 0] },
  { name: "CMYK no mask", color: "DeviceCMYK", samples: [255, 0, 0, 0] },
  { name: "RGB channel selection", compressed: true, color: "DeviceRGB", samples: [255, 0, 0, 254, 0, 0, 255, 1, 0, 255, 0, 1, 0, 255, 255], mask: [255, 255, 0, 0, 0, 0], decode: [1, 0, 1, 0, 1, 0] },
  { name: "CMYK channel selection including K", compressed: true, color: "DeviceCMYK", samples: [255, 0, 0, 0, 254, 0, 0, 0, 255, 1, 0, 0, 255, 0, 1, 0, 255, 0, 0, 255], mask: [255, 255, 0, 0, 0, 0, 0, 0] },
];

function fixture(entry: typeof cases[number], masked: boolean) {
  const components = entry.color === "DeviceCMYK" ? 4 : 3;
  const width = entry.samples.length / components;
  const doc = PdfDocument.create(), page = doc.addPage([width * 8, 8]);
  const image = cosStream(cosDict({
    Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(width), Height: cosNumber(1),
    ColorSpace: cosName(entry.color), BitsPerComponent: cosNumber(8),
    ...(entry.compressed ? { Filter: cosName("FlateDecode") } : {}),
    ...(masked && entry.mask ? { Mask: cosArray(entry.mask.map(value => cosNumber(value))) } : {}),
    ...(entry.decode ? { Decode: cosArray(entry.decode.map(value => cosNumber(value))) } : {}),
  }), entry.compressed ? encodeFlate(new Uint8Array(entry.samples)) : new Uint8Array(entry.samples));
  dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ I: doc.cos.allocateObject(image) }) }));
  dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    `1 1 0 rg 0 0 ${width * 8} 8 re f q ${width * 8} 0 0 8 0 0 cm /I Do Q`,
  ))));
  return doc.save();
}

for (const retained of [false, true]) {
  test.each(cases)(`${retained ? "retained" : "buffered"} renderer masks source samples: $name`, async entry => {
    async function render(masked: boolean) {
      const bytes = fixture(entry, masked);
      if (!retained) return renderDisplayListToBitmap(PdfDocument.load(bytes).getPages()[0]!.evaluateDisplayList(), { scale: 1 });
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
      const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
      const doc = await PdfRetainedDocument.open(source, storage);
      try {
        const page = (await doc.pages().next()).value!;
        const width = entry.samples.length / (entry.color === "DeviceCMYK" ? 4 : 3) * 8;
        async function* operations() { for await (const event of page.evaluateSteps(storage)) if (!event.captured) yield event.operation; }
        return await renderOperationStreamWindow({ width, height: 8 }, operations, { x: 0, y: 0, width, height: 8 }, { scale: 1 });
      } finally {
        await doc.close(); await source.close();
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      }
    }
    const actual = await render(true), visible = await render(false);
    // Recorded Poppler 24.02 and PDFium controls: matching RGB/CMYK masks reveal
    // yellow; without the mask, inverted red is cyan and device CMYK is unchanged.
    const first = entry.mask ? [255, 255, 0, 255] : entry.color === "DeviceRGB" ? [0, 255, 255, 255] : [0, 185, 242, 255];
    for (let x = 0; x < actual.width; x++) for (let y = 0; y < actual.height; y++) {
      const offset = (y * actual.width + x) * 4;
      expect(Array.from(actual.data.subarray(offset, offset + 4)), `pixel ${x},${y}`).toEqual(
        x < 8 ? first : Array.from(visible.data.subarray(offset, offset + 4)),
      );
    }
  });
}
