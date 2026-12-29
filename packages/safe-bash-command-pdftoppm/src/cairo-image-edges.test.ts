import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosDict, cosNumber, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync } from "./index.js";

// Poppler 26.12 Cairo bounds, expressed as half-open output rectangles.
const placements = [
  { rotation: 0, size: [192, 128], bounds: [112, 16, 144, 48] },
  { rotation: 90, size: [128, 192], bounds: [80, 112, 112, 144] },
  { rotation: 180, size: [192, 128], bounds: [48, 80, 80, 112] },
  { rotation: 270, size: [128, 192], bounds: [16, 48, 48, 80] },
];

for (const route of ["retained", "async", "sync"] as const)
  for (const sourceSize of [1, 16]) for (const scale of [1, 0.5]) {
    test.each(placements)(`Cairo image edges at $rotation degrees (${route}, ${sourceSize}px, scale ${scale})`, async ({ rotation, size, bounds }) => {
      const document = PdfDocument.create(), page = document.addPage([192, 128]);
      dictSet(page.pageDict, "Rotate", cosNumber(rotation));
      const rgb = Uint8Array.from({ length: sourceSize * sourceSize * 3 }, (_, at) => at % 3 === 0 ? 255 : 0);
      page.drawImage(document.embedRgbImage(sourceSize, sourceSize, rgb), { x: 112, y: 80, width: 32, height: 32 });
      const input = document.save();
      const args = ["-png", "-singlefile", ...(scale === 1 ? ["-r", "72"] : ["-scale-to", "96"]), "/in.pdf", "/out"];
      let output: Uint8Array;
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/in.pdf", input);
          const argumentValues = createCommandArguments(args);
          const result = await createPdftocairoCommand().execute({
            command: "pdftocairo", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() { throw new Error("Unexpected stdout"); } },
            stderr: { async write() { throw new Error("Unexpected stderr"); } },
          });
          expect(result.exitCode).toBe(0);
          output = await readFuseFile(fs, "/out.png");
        } finally { await fs.destroy(); }
      } else {
        const files = new Map([["/in.pdf", input]]);
        const run = route === "sync" ? runPdftocairoCliSync : runPdftocairoCli;
        expect(await run(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        output = files.get("/out.png")!;
      }
      const bitmap = decodePng(output);
      expect([bitmap.width, bitmap.height]).toEqual(size.map(value => value * scale));
      const [left, top, right, bottom] = bounds.map(value => value * scale) as [number, number, number, number];
      const expected = new Uint8Array(bitmap.data.length).fill(255);
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
        const at = (y * bitmap.width + x) * 4;
        expected[at + 1] = expected[at + 2] = 0;
      }
      expect(bitmap.data.findIndex((value, at) => value !== expected[at]), "first differing channel").toBe(-1);
    });
  }

for (const format of ["png", "tiff"]) for (const transparent of [false, true]) {
  test(`Cairo ${format} preserves clipped image edges (transparent: ${transparent})`, async () => {
    const document = PdfDocument.create(), page = document.addPage([12, 12]);
    const image = document.embedRgbImage(1, 1, new Uint8Array([255, 0, 0]));
    dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ Im: image.xobjectRef }) }));
    // The clip cuts the left and lower edges; the image defines the other two.
    page.setRawContentStream("q 4 4 8 8 re W n 6 0 0 6 2 2 cm /Im Do Q");
    const files = new Map([["in.pdf", document.save()]]);
    const args = [`-${format}`, ...(format === "tiff" ? ["-tiffcompression", "none"] : []),
      ...(transparent ? ["-transp"] : []), "-singlefile", "-r", "72", "in.pdf", "out"];
    expect(await runPdftocairoCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    let pixels: Uint8Array;
    if (format === "png") {
      const bitmap = decodePng(files.get("out.png")!);
      expect([bitmap.width, bitmap.height]).toEqual([12, 12]);
      pixels = bitmap.data;
    } else {
      const bytes = files.get("out.tif")!, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const ifd = view.getUint32(4, true), tags = new Map<number, number>();
      for (let i = 0; i < view.getUint16(ifd, true); i++) {
        const at = ifd + 2 + i * 12;
        tags.set(view.getUint16(at, true), view.getUint32(at + 8, true));
      }
      expect([tags.get(256), tags.get(257), tags.get(277)]).toEqual([12, 12, transparent ? 4 : 3]);
      pixels = bytes.subarray(tags.get(273)!, tags.get(273)! + tags.get(279)!);
    }
    const channels = format === "png" || transparent ? 4 : 3;
    const expected = new Uint8Array(12 * 12 * channels).fill(transparent ? 0 : 255);
    for (let y = 4; y < 8; y++) for (let x = 4; x < 8; x++) {
      const at = (y * 12 + x) * channels;
      expected[at] = 255; expected[at + 1] = expected[at + 2] = 0;
      if (channels === 4) expected[at + 3] = 255;
    }
    expect(pixels).toEqual(expected);
  });
}
