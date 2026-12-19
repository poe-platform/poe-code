import assert from "node:assert/strict";
import { it } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// Read the uncompressed EXR header, channel descriptors, offsets and scanlines
// independently of the product decoder; compare IEEE-754 words, not previews.
function assertFloatChannels(bytes: Buffer, input: Buffer, alpha: boolean) {
  assert.equal(bytes.readUInt32LE(0), 20000630);
  assert.equal(bytes.readUInt32LE(4), 2);
  let offset = 8;
  const string = () => {
    const end = bytes.indexOf(0, offset);
    assert.ok(end >= offset);
    const value = bytes.toString("ascii", offset, end);
    offset = end + 1;
    return value;
  };
  const channels: string[] = [];
  while (bytes[offset] !== 0) {
    const name = string(), type = string();
    const length = bytes.readUInt32LE(offset);
    offset += 4;
    const end = offset + length;
    if (name === "channels") {
      assert.equal(type, "chlist");
      while (bytes[offset] !== 0) {
        channels.push(string());
        assert.equal(bytes.readUInt32LE(offset), 2, "FLOAT channel");
        assert.equal(bytes.readUInt32LE(offset + 8), 1, "x sampling");
        assert.equal(bytes.readUInt32LE(offset + 12), 1, "y sampling");
        offset += 16;
      }
    } else if (name === "compression") {
      assert.equal(bytes[offset], 0);
    } else if (name === "dataWindow") {
      assert.deepEqual([0, 4, 8, 12].map(i => bytes.readInt32LE(offset + i)), [0, 0, 2, 1]);
    }
    offset = end;
  }
  offset++;
  assert.deepEqual(channels, alpha ? ["A", "B", "G", "R"] : ["B", "G", "R"]);
  for (let y = 0; y < 2; y++) {
    const row = Number(bytes.readBigUInt64LE(offset + y * 8));
    assert.equal(bytes.readInt32LE(row), y);
    assert.equal(bytes.readUInt32LE(row + 4), channels.length * 3 * 4);
    for (const [channelIndex, channel] of channels.entries()) {
      const plane = ["G", "B", "R", "A"].indexOf(channel);
      for (let x = 0; x < 3; x++) {
        assert.equal(bytes.readUInt32LE(row + 8 + (channelIndex * 3 + x) * 4),
          input.readUInt32LE((plane * 6 + y * 3 + x) * 4), `${channel}[${x},${y}]`);
      }
    }
  }
}

for (const alpha of [false, true]) {
  it(`bundled ffmpeg preserves exact EXR float ${alpha ? "RGBA" : "RGB"} samples`, async t => {
    const format = alpha ? "gbrapf32le" : "gbrpf32le";
    const input = Buffer.alloc(6 * (alpha ? 4 : 3) * 4);
    const offsets = [2, 4, 0, 6]; // Input plane order is G, B, R, A.
    for (let plane = 0; plane < (alpha ? 4 : 3); plane++) {
      for (let pixel = 0; pixel < 6; pixel++) {
        input.writeFloatLE(((pixel + offsets[plane]!) % 9) / 8, (plane * 6 + pixel) * 4);
      }
    }
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", "3x2", "-i", "/in", "-frames:v", "1", "-c:v", "exr", "-pix_fmt", format,
      "-f", "image2", "/out.exr"], { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assertFloatChannels(Buffer.from(await readFuseFile(fs, "/out.exr")), input, alpha);
  });
}
