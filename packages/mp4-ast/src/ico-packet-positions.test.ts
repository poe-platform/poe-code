import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { icoAst } from "./containers/ico.js";

it("retains PNG directory offsets for every ICO packet", () => {
  const icons = [
    { width: 2, height: 3, color: [255, 0, 0, 255] },
    { width: 4, height: 2, color: [0, 255, 0, 128] }
  ].map(({ width, height, color }) => ({
    width, height,
    png: encodeImage({ width, height, channels: 4, format: "png", space: "srgb", depth: "uchar",
      density: 72, hasAlpha: true,
      data: Uint8Array.from(Array.from({ length: width * height }, () => color).flat())
    }, { format: "png" }).data
  }));
  const header = Buffer.alloc(6 + icons.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(icons.length, 4);
  let offset = header.length;
  const expected = icons.map(({ width, height, png }, stream_index) => {
    const entry = 6 + stream_index * 16;
    header[entry] = width;
    header[entry + 1] = height;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    const packet = { stream_index, size: String(png.length), pos: String(offset) };
    offset += png.length;
    return packet;
  });
  const bytes = Buffer.concat([header, ...icons.map(({ png }) => png)]);
  const result = icoAst().probe(bytes, { showPackets: true });
  assert.deepEqual(result.packets?.map(({ stream_index, size, pos }) => ({ stream_index, size, pos })), expected);
  assert.deepEqual(result.streams.map(({ codec_name, width, height }) => ({ codec_name, width, height })), [
    { codec_name: "png", width: 2, height: 3 },
    { codec_name: "png", width: 4, height: 2 }
  ]);
});
