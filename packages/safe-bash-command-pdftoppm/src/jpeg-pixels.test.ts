import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decode as decodeJpeg } from "jpeg-js";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftoppmCommand, runPdftoppmCli } from "./index.js";

for (const retained of [false, true]) it.each([
  ["-jpeg"],
  ["-jpeg", "-jpegopt", "quality=95"],
  ["-gray", "-jpeg"],
  ["-jpegcmyk"],
  ["-tiff", "-tiffcompression", "jpeg"],
])(`preserves edges in case %# (retained=${retained})`, async (...flags) => {
  const doc = PdfDocument.create();
  const page = doc.addPage([200, 120]);
  page.drawRect({ x: 20, y: 20, width: 70, height: 80, fill: { r: 1, g: 0, b: 0 } });
  page.drawRect({ x: 110, y: 20, width: 70, height: 80, fill: { r: 0, g: 0, b: 1 } });
  page.drawLine({ x1: 10, y1: 110, x2: 190, y2: 10, stroke: { r: 0, g: 0.5, b: 0 }, strokeWidth: 6 });
  page.drawText("Hello", { x: 60, y: 100, size: 14 });
  const input = doc.save();
  async function render(options: string[], extension: string) {
    const argv = [...options, "-r", "72", "-singlefile", "in.pdf", "out"];
    if (!retained) {
      const files = new Map([["in.pdf", input]]);
      expect((await runPdftoppmCli(argv, files)).exitCode).toBe(0);
      return files.get(`out.${extension}`)!;
    }
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", input);
    const args = createCommandArguments(argv);
    const result = await createPdftoppmCommand().execute({ command: "pdftoppm", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, stdin: (async function* () {})(), signal: new AbortController().signal, stdout: { write: async () => {} }, stderr: { write: async () => {} } });
    expect(result.exitCode).toBe(0);
    return readFuseFile(fs, `/out.${extension}`);
  }
  const expected = decodePng(await render(flags.includes("-gray") ? ["-png", "-gray"] : ["-png"], "png"));
  let jpeg = await render(flags, flags.includes("-tiff") ? "tif" : "jpg");
  if (flags.includes("-tiff")) {
    const view = new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
    const ifd = view.getUint32(4, true);
    let offset = 0, length = 0;
    for (let i = 0; i < view.getUint16(ifd, true); i++) {
      const at = ifd + 2 + i * 12;
      if (view.getUint16(at, true) === 273) offset = view.getUint32(at + 8, true);
      if (view.getUint16(at, true) === 279) length = view.getUint32(at + 8, true);
    }
    jpeg = jpeg.subarray(offset, offset + length);
  }
  // Decode independently: byte parity between encoders cannot detect scrambled AC coefficients.
  const actual = decodeJpeg(jpeg);
  expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
  let squaredError = 0;
  for (let i = 0; i < actual.data.length; i++) {
    if (i % 4 !== 3) squaredError += (actual.data[i]! - expected.data[i]!) ** 2;
  }
  expect(Math.sqrt(squaredError / (actual.width * actual.height * 3)) / 255).toBeLessThan(0.05);
});
