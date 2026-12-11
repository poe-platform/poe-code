import { crc32 } from "node:zlib";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

it.each([
  { background: undefined, rgb: [255, 255, 255] },
  { background: "lime", rgb: [0, 255, 0] },
  { background: "#123456", rgb: [18, 52, 86] },
])(`writes truecolor PNG montage metadata via sync: $background`, async ({ background, rgb }) => {
  const args = ["xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0",
    ...(background ? ["-background", background] : []), "png24:-"];

  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const image = decodeImage(output);
  expect([image.width, image.height]).toEqual([2, 1]);
  expect(Buffer.from(image.data).toString("hex")).toBe("ff0000ff0000ffff");
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
  const chunks = new Map<string, Uint8Array[]>();
  for (let offset = 8; offset < output.length; offset += view.getUint32(offset) + 12) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...output.subarray(offset + 4, offset + 8));
    expect(view.getUint32(offset + 8 + length)).toBe(crc32(output.subarray(offset + 4, offset + 8 + length)));
    chunks.set(type, [...chunks.get(type) ?? [], output.slice(offset + 8, offset + 8 + length)]);
  }
  expect([...chunks.get("IHDR")![0]!.subarray(8, 10)]).toEqual([8, 2]);
  expect(chunks.get("bKGD")?.map(bytes => [...bytes])).toEqual([rgb.flatMap(value => [0, value])]);
  // ImageMagick 7.1.2-35 emits the default sRGB chromaticities for each sheet.
  expect(chunks.get("cHRM")?.map(bytes => {
    const coordinates = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return Array.from({ length: bytes.length / 4 }, (_, index) => coordinates.getUint32(index * 4));
  })).toEqual([[31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000]]);
  const names = [...chunks.keys()];
  expect(names.indexOf("bKGD")).toBeLessThan(names.indexOf("IDAT"));
  expect(names.indexOf("cHRM")).toBeLessThan(names.indexOf("IDAT"));
});
