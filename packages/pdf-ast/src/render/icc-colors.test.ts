import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosName } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

const input = readFileSync(new URL("../fixtures/pdfjs-transparency_group.pdf", import.meta.url));

it("uses the original Illustrator Adobe RGB transparency fixture", () => {
  expect(createHash("sha256").update(input).digest("hex")).toBe("029dd50635adee0711836095b76aab62226ca8731f6642a9454b25e2668226dd");
});

for (const retained of [false, true]) for (const deviceRgb of [false, true]) {
  it(`matches color-managed Poppler gradient interiors (retained=${retained}, DeviceRGB=${deviceRgb})`, async () => {
    const doc = PdfDocument.load(input);
    if (deviceRgb) {
      let replaced = 0;
      for (const object of doc.cos.objects.values()) {
        const node = object.value;
        if (node.kind === "array" && node.items[0]?.kind === "name" && node.items[0].decoded === "ICCBased") {
          doc.cos.objects.set(object.objectNumber, { ...object, value: cosName("DeviceRGB") }); replaced++;
        }
      }
      expect(replaced).toBe(2);
    }
    let width: number, data: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", deviceRgb ? doc.save() : input);
      const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
      const document = await PdfRetainedDocument.open(source, storage);
      try {
        const page = (await document.pages().next()).value!;
        const image = await renderRetainedPagePixels(page, storage, { scale: 60 / 72, tileSize: 800 });
        width = image.width;
        const chunks = []; for await (const chunk of image.pixels) chunks.push(chunk.slice());
        data = new Uint8Array(Buffer.concat(chunks));
      } finally { await document.close(); await source.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else {
      const image = doc.getPage(0).renderToBitmap({ scale: 60 / 72 });
      width = image.width; data = image.data;
    }
    // Poppler 26.08: pdftoppm -r 60 -png transparency_group.pdf out.
    // The control replaces only the two ICCBased arrays with DeviceRGB.
    for (const [x, y, managed, control] of [
      [170, 180, [230, 167, 39], [213, 165, 56]],
      [375, 290, [191, 22, 80], [163, 28, 80]],
      // The first two overlap references use Poppler 24.02 with color management.
      [333, 200, [17, 35, 35], [6, 35, 31]],
      [356, 222, [32, 11, 57], [24, 10, 52]],
    ] as const) {
      const actual = data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3);
      (deviceRgb ? control : managed).forEach((channel, i) => expect(Math.abs(actual[i]! - channel), `${x},${y}: ${actual}`).toBeLessThanOrEqual(2));
    }
  });
}
