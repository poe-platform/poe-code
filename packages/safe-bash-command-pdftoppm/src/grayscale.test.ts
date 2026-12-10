import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

async function render(input: Uint8Array, flags: string[], path: string, extension = "png") {
  const argv = [...flags, "-r", "72", "-singlefile", "in.pdf", "out"];
  if (path === "retained") {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", input);
    const args = createCommandArguments(argv);
    const result = await createPdftoppmCommand().execute({ command: "pdftoppm", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: fs, stdin: (async function* () {})(), signal: new AbortController().signal, stdout: { write: async () => {} }, stderr: { write: async () => {} } });
    expect(result.exitCode).toBe(0);
    return readFuseFile(fs, `/out.${extension}`);
  }
  const files = new Map([["in.pdf", input]]);
  const run = path === "sync" ? runPdftoppmCliSync : runPdftoppmCli;
  expect((await run(argv, files)).exitCode).toBe(0);
  return files.get(`out.${extension}`)!;
}

// pdf.js issue4246.pdf, revision 9e2f31c8438ce32e38c4ef686c4698778315e708,
// with only the image /Mask removed. Expected rasters come from Poppler 26.08.0.
for (const mode of ["gray", "color"]) {
  it.each(["buffered", "sync", "retained"])(`matches native Poppler's complete unmasked ${mode} page (%s)`, async path => {
    const input = readFileSync(new URL("./fixtures/unmasked-palette.pdf", import.meta.url));
    const expected = decodePng(readFileSync(new URL(`./fixtures/unmasked-palette-${mode}.png`, import.meta.url)));
    const actual = decodePng(await render(input, mode === "gray" ? ["-png", "-gray"] : ["-png"], path));
    expect(actual.width).toBe(expected.width);
    expect(actual.height).toBe(expected.height);
    expect(Buffer.from(actual.data).equals(Buffer.from(expected.data))).toBe(true);
  });
}

it.each(["buffered", "sync", "retained"])("rounds selected grayscale colors in PNG, TIFF and default PGM (%s)", async path => {
  const doc = PdfDocument.create();
  const page = doc.addPage([3, 1]);
  for (const [x, [r, g, b]] of [[255, 134, 0], [244, 125, 0], [255, 174, 0]].entries()) {
    page.drawRect({ x, y: 0, width: 1, height: 1, fill: { r: r! / 255, g: g! / 255, b: b! / 255 } });
  }
  const png = decodePng(await render(doc.save(), ["-gray", "-png"], path));
  expect(Array.from(png.data)).toEqual([156, 156, 156, 255, 147, 147, 147, 255, 179, 179, 179, 255]);
  const tiff = await render(doc.save(), ["-gray", "-tiff", "-tiffcompression", "none"], path, "tif");
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const ifd = view.getUint32(4, true);
  const tags = new Map<number, number>();
  for (let i = 0; i < view.getUint16(ifd, true); i++) {
    const at = ifd + 2 + i * 12;
    tags.set(view.getUint16(at, true), view.getUint32(at + 8, true));
  }
  const offset = tags.get(273)!;
  expect(Array.from(tiff.subarray(offset, offset + 3))).toEqual([156, 147, 179]);
  const pgm = await render(doc.save(), ["-gray"], path, "pgm");
  expect(Array.from(pgm.subarray(-3))).toEqual([156, 147, 179]);
});
