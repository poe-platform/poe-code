import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { runMagickCliSync } from "./index.js";

const original = readFileSync(new URL("./fixtures/image-ast/tiff/ExifTool.tif", import.meta.url));
// Append an IFD with tag 700 while keeping the original ICC/IPTC and pixel offsets.
function fixture(creator: string) {
  const xmp = new TextEncoder().encode(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmp:CreatorTool="${creator}" dc:rights="QA TIFF rights"/></rdf:RDF></x:xmpmeta>`);
  const little = original[0] === 73, old = new DataView(original.buffer, original.byteOffset, original.byteLength);
  const ifd = old.getUint32(4, little), count = old.getUint16(ifd, little), offset = original.length;
  const entry = offset + 2 + count * 12, profile = entry + 16;
  const input = new Uint8Array(profile + xmp.length), view = new DataView(input.buffer);
  input.set(original); view.setUint32(4, offset, little); view.setUint16(offset, count + 1, little);
  input.set(original.subarray(ifd + 2, ifd + 2 + count * 12), offset + 2);
  view.setUint16(entry, 700, little); view.setUint16(entry + 2, 1, little);
  view.setUint32(entry + 4, xmp.length, little); view.setUint32(entry + 8, profile, little);
  input.set(xmp, profile);
  return { input, xmp };
}

  for (const creator of ["Adobe Photoshop CS5 Windows", "QA TIFF Creator"]) it(`preserves TIFF XMP in PNG and removes it explicitly (sync, ${creator})`, async () => {
    const { input, xmp } = fixture(creator);
    const pixels = decodeImage(original);
    const files = new Map([["/input.tif", input as Uint8Array]]);

    const run = async (args: string[]) => {
      return runMagickCliSync(args, files);
    };
    const read = async (name: string) => files.get(name)!;
    for (const ping of [false, true]) {
      expect(await run(["identify", ...(ping ? ["-ping"] : []), "-format", "%[profiles]|%[xmp:CreatorTool]", "/input.tif"]))
        .toMatchObject({ exitCode: 0, stdout: `icc,iptc,xmp|${creator}`, stderr: "" });
    }
    expect(await run(["/input.tif", "/output.png"])).toMatchObject({ exitCode: 0, stderr: "" });
    const png = await read("/output.png"), decoded = decodeImage(png);
    expect(decoded.xmp).toEqual(xmp);
    expect(decoded.icc).toEqual(pixels.icc);
    expect(decodeImage(input).iptc).toEqual(pixels.iptc);
    expect(decodeImage(input).exif).toEqual(pixels.exif);
    expect(decoded.data).toEqual(pixels.data);
    expect(readImageMetadata(png).xmp).toEqual(xmp);
    for (const options of [["-strip"], ["+profile", "xmp"], ["+profile", "*"]]) {
      expect(await run(["/input.tif", ...options, "/stripped.png"])).toMatchObject({ exitCode: 0, stderr: "" });
      const stripped = decodeImage(await read("/stripped.png"));
      expect(stripped.xmp).toBeUndefined();
      expect(stripped.data).toEqual(pixels.data);
      if (options[1] === "xmp") {
        expect(stripped.icc).toEqual(pixels.icc);
      }
    }
  });
