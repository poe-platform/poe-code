import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { createFfmpegCommand } from "./index.js";

const data = new Uint8Array(4 * 3 * 4);
for (let y = 0; y < 3; y++) {
  for (let x = 0; x < 4; x++) data.set([x * 40, y * 50, 100, 255], (y * 4 + x) * 4);
}
const input = encodeImage({
  width: 4, height: 3, channels: 4, data,
  format: "png", space: "srgb", depth: "uchar", density: 72, hasAlpha: true
}, { format: "png" }).data;

// Dimensions and every expected pixel below were verified against
// FFmpeg n9.0.2-39-g7adfbe40dc-20261031.
for (const [dimensions, width, height] of [
  ["iw*1.375:ih*1.5", 5, 4],
  ["iw*1.625:ih*1.5", 6, 4],
  ["iw/0.75:ih/0.625", 5, 4],
  ["5.5:4.5", 5, 4],
  ["6:5", 6, 5],
  ["0:0", 4, 3]
] as const) {
  it(`truncates pad ${dimensions} to ${width}x${height}`, async () => {
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/input.png", input);
    const filter = `pad=${dimensions}:0:0:black`;
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-i", "/input.png", "-vf", filter, "-frames:v", "1", "/output.png"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const output = decodeImage(volume.readFileSync("/output.png") as Buffer);
    assert.equal(output.width, width);
    assert.equal(output.height, height);
    const expected = new Uint8Array(width * height * 4);
    for (let offset = 3; offset < expected.length; offset += 4) expected[offset] = 255;
    for (let row = 0; row < 3; row++) {
      expected.set(data.subarray(row * 16, (row + 1) * 16), row * width * 4);
    }
    assert.deepEqual(output.data, expected);
  });
}
