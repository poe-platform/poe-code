import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePngImage, encodePngImage } from "../src/image-ast.js";

test("bundled image-ast keeps compact grayscale transparency after a crop", () => {
  // ImageMagick 7.1.2-35/-38: two-bit gray with transparency sample 2.
  const data = Uint8Array.of(85,85,85,255,170,170,170,0,170,170,170,0,85,85,85,255);
  const output = Buffer.from(encodePngImage({ density: 72, width: 2, height: 2, data, format: "png", space: "b-w", channels: 2, depth: "uchar", hasAlpha: true }));
  assert.deepEqual([...output.subarray(24, 26)], [2, 0]);
  const keys: number[] = [];
  for (let offset = 8; offset < output.length; offset += output.readUInt32BE(offset) + 12) {
    if (output.toString("ascii", offset + 4, offset + 8) === "tRNS") keys.push(output.readUInt16BE(offset + 8));
  }
  assert.deepEqual(keys, [2]);
  assert.deepEqual(decodePngImage(output).data, data);
});
