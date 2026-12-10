import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { decodePng, renderDisplayListToSvg, renderOperationStreamWindow } from "./raster.js";
import { PdfDocument } from "../document.js";
import { cosArray, cosDict, cosName, cosNumber, dictGet, dictSet } from "../ast.js";

const input = readFileSync(new URL("../fixtures/pdfjs-issue6931_reduced.pdf", import.meta.url));
const pixel = (image: { width: number; data: Uint8Array }, x: number, y: number) => [
  ...image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)
];

it("renders the sampled TR logo", () => {
  const doc = PdfDocument.load(input);
  const image = doc.getPage(0).renderToBitmap({ scale: 1200 / 792 });
  expect([image.width, image.height]).toEqual([927, 1200]);
  expect(pixel(image, 800, 500)).toEqual([253, 253, 253]);
});

it.each(["TR", "TR2"])(
  "preserves %s across save/restore and resets Identity, with TR2 precedence",
  async (key) => {
    const source = PdfDocument.load(input);
    const functions = [11, 12, 13, 13].map((id) => source.cos.objects.get(id)!.value);
    const doc = PdfDocument.create(),
      page = doc.addPage([70, 10]);
    const transfer = cosArray(functions.map((fn) => doc.cos.allocateObject(fn)));
    const invert = cosDict({
      FunctionType: cosNumber(2),
      Domain: cosArray([cosNumber(0), cosNumber(1)]),
      C0: cosArray([cosNumber(1)]),
      C1: cosArray([cosNumber(0)]),
      N: cosNumber(1)
    });
    dictSet(
      page.pageDict,
      "Resources",
      cosDict({
        ExtGState: cosDict({
          T: cosDict({ [key]: transfer }),
          I: cosDict({ TR: cosName("Identity") }),
          P: cosDict({ TR: transfer, TR2: cosName("Default") }),
          S: cosDict({ TR: invert })
        })
      })
    );
    page.setRawContentStream(
      "0.0078431372549 g 0 0 10 10 re f q /T gs 10 0 10 10 re f Q 20 0 10 10 re f /T gs /I gs 30 0 10 10 re f /T gs /P gs 40 0 10 10 re f /S gs 50 0 10 10 re f /T gs 0.25098039215686274 g 60 0 10 10 re f"
    );
    const image = page.renderToBitmap({ scale: 1 });
    expect([5, 15, 25, 35, 45, 55, 65].map((x) => pixel(image, x, 5))).toEqual([
      [2, 2, 2],
      [253, 253, 253],
      [2, 2, 2],
      [2, 2, 2],
      [2, 2, 2],
      [253, 253, 253],
      [193, 194, 195]
    ]);
    const list = page.evaluateDisplayList();
    const svg = renderDisplayListToSvg(list);
    const encoded = svg.split("data:image/png;base64,")[1]!.split('"')[0]!;
    expect(decodePng(new Uint8Array(Buffer.from(encoded, "base64")))).toEqual(image);

    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", doc.save());
    const sourceFile = await PdfFileSource.open(fs, "/input.pdf"),
      storage = { fs: fs, directory: "/scratch" };
    const retained = await PdfRetainedDocument.open(sourceFile, storage);
    const pixels = new PagedStorage({
      fs:fs,
      cwd: "/scratch",
      env: {},
      signal: new AbortController().signal
    });
    try {
      const retainedPage = (await retained.pages().next()).value!;
      const operations = async function* () {
        for await (const event of retainedPage.evaluateSteps(storage, { imageStorage: pixels }))
          if (!event.captured) yield event.operation;
      };
      expect(
        await renderOperationStreamWindow(
          list,
          operations,
          { x: 0, y: 0, width: 70, height: 10 },
          { scale: 1 }
        )
      ).toEqual(image);
    } finally {
      await pixels.close();
      await retained.close();
      await sourceFile.close();
    }

    // The source tables are different by channel, not a shared inversion.
    for (const [id, expected] of [
      [11, 253],
      [12, 253],
      [13, 253]
    ]) {
      const node = source.cos.objects.get(id!)!.value;
      expect(node.kind).toBe("stream");
      if (node.kind === "stream") {
        expect(dictGet(node.dict, "BitsPerSample")).toMatchObject({ kind: "number", value: 8 });
        expect(source.cos.decodeStream(node)[2]).toBe(expected);
      }
    }
  }
);
