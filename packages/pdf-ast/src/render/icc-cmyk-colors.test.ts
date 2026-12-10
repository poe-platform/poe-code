import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

const input = readFileSync(new URL("../fixtures/libreoffice-pattern-fill.pdf", import.meta.url));

it("uses the original LibreOffice CMYK pattern fixture", () => {
  expect(createHash("sha256").update(input).digest("hex")).toBe("5942f1d91f51c41671bf11c6d513a53e7bf18657f1ae5fd0b26328b4a1314b5d");
});

for (const retained of [false, true]) for (const deviceCmyk of [false, true]) {
  it(`matches color-managed Poppler spot pattern interiors (retained=${retained}, DeviceCMYK=${deviceCmyk})`, async () => {
    const doc = PdfDocument.load(input);
    if (deviceCmyk) {
      let replaced = 0;
      for (const object of doc.cos.objects.values()) {
        const node = object.value;
        if (node.kind === "array" && node.items[0]?.kind === "name" && node.items[0].decoded === "ICCBased") {
          doc.cos.objects.set(object.objectNumber, { ...object, value: cosName("DeviceCMYK") }); replaced++;
        }
      }
      expect(replaced).toBe(1);
    }
    let width: number, data: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", deviceCmyk ? doc.save() : input);
      const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
      const document = await PdfRetainedDocument.open(source, storage);
      try {
        const page = (await document.pages().next()).value!;
        const image = await renderRetainedPagePixels(page, storage, { scale: 1100 / 792, tileSize: 800 });
        width = image.width;
        const chunks = []; for await (const chunk of image.pixels) chunks.push(chunk.slice());
        data = new Uint8Array(Buffer.concat(chunks));
      } finally { await document.close(); await source.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else {
      const image = doc.getPage(0).renderToBitmap({ scale: 1100 / 792 });
      width = image.width; data = image.data;
    }
    // Color-managed Poppler reference; DeviceCMYK keeps the existing fallback.
    for (const [x, y, managed, control] of [
      [280, 55, [180, 84, 19], [194, 79, 22]],
      [330, 55, [180, 84, 19], [194, 79, 22]],
      [280, 105, [180, 84, 19], [194, 79, 22]],
      [330, 105, [180, 84, 19], [194, 79, 22]],
    ] as const) {
      const actual = data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3);
      (deviceCmyk ? control : managed).forEach((channel, i) => expect(Math.abs(actual[i]! - channel), `${x},${y}: ${actual}`).toBeLessThanOrEqual(2));
    }
  });
}

for (const retained of [false, true]) for (const shading of [false, true]) {
  it(`converts CMYK LUT vector/shading colors (retained=${retained}, shading=${shading})`, async () => {
    const fixture = PdfDocument.load(input);
    const stream = [...fixture.cos.objects.values()].map(object => object.value).find(node => node.kind === "stream" && dictGet(node.dict, "N"));
    if (stream?.kind !== "stream") throw new Error("Missing ICC fixture");
    const doc = PdfDocument.create(), page = doc.addPage([10, 10]);
    const profile = doc.cos.allocateObject(cosStream(cosDict({ N: cosNumber(4), Alternate: cosName("DeviceCMYK") }), fixture.cos.decodeStream(stream)));
    const space = cosArray([cosName("ICCBased"), profile]);
    const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
    dictSet(page.pageDict, "Resources", cosDict({
      ColorSpace: cosDict({ Profile: space }),
      Shading: cosDict({ Sh: cosDict({
        ShadingType: cosNumber(2), ColorSpace: space, Coords: numbers([0, 0, 10, 0]),
        Function: cosDict({ FunctionType: cosNumber(2), Domain: numbers([0, 1]),
          C0: numbers([.2, .7, .9, .1]), C1: numbers([.2, .7, .9, .1]), N: cosNumber(1) }),
      }) }),
    }));
    page.setRawContentStream(shading ? "/Sh sh" : "/Profile cs .2 .7 .9 .1 scn 0 0 10 10 re f");
    let data: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
      const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
      const document = await PdfRetainedDocument.open(source, storage);
      try {
        const page = (await document.pages().next()).value!;
        const image = await renderRetainedPagePixels(page, storage, { scale: 1 });
        const chunks = []; for await (const chunk of image.pixels) chunks.push(chunk.slice());
        data = new Uint8Array(Buffer.concat(chunks));
      } finally { await document.close(); await source.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else data = page.renderToBitmap({ scale: 1 }).data;
    // LittleCMS perceptual CMYK to sRGB, also checked independently at the transform layer.
    [185, 97, 51].forEach((channel, i) => expect(Math.abs(data[i]! - channel)).toBeLessThanOrEqual(2));
  });
}
