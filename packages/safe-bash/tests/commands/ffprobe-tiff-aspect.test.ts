import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";

// Independent 4x2 RGB TIFFs; recorded FFprobe 5.1.4 ratios match FFmpeg 7.0.2.
const fixtures = [
  {
    "name": "le",
    "hex": "49492a00080000000d000001040001000000040000000101040001000000020000000201030003000000aa0000000301030001000000010000000601030001000000020000001101040001000000c00000001501030001000000030000001601040001000000020000001701040001000000180000001a01050001000000b00000001b01050001000000b80000001c0103000100000001000000280103000100000002000000000000000800080008009000000001000000480000000100000000070e151c232a31383f464d545b626970777e858c939aa1"
  },
  {
    "name": "be",
    "hex": "4d4d002a00000008000d0100000400000001000000040101000400000001000000020102000300000003000000aa0103000300000001000100000106000300000001000200000111000400000001000000c0011500030000000100030000011600040000000100000002011700040000000100000018011a000500000001000000b0011b000500000001000000b8011c00030000000100010000012800030000000100020000000000000008000800080000009000000001000000480000000100070e151c232a31383f464d545b626970777e858c939aa1"
  }
];

for (const { name, hex } of fixtures) {
  test(`bundled ffprobe preserves ${name} TIFF resolution ratios and stored geometry`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
    try {
      const bytes = Buffer.from(hex, "hex");
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const little = name === "le";
      for (const [x, y, sample, display] of [
        [144, 72, "1:2", "1:1"], [72, 144, "2:1", "4:1"], [72, 72, "1:1", "2:1"]
      ] as const) {
        view.setUint32(176, x, little);
        view.setUint32(184, y, little);
        await writeFuseFile(fs, "/in.tif", bytes);
        const result = await shell.exec("ffprobe -v error -show_entries " +
          "stream=width,height,sample_aspect_ratio,display_aspect_ratio:frame=width,height,sample_aspect_ratio " +
          "-of json /in.tif");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const frame = { width: 4, height: 2, sample_aspect_ratio: sample };
        assert.deepEqual(JSON.parse(result.stdout), {
          frames: [frame], programs: [], stream_groups: [],
          streams: [{ ...frame, display_aspect_ratio: display }]
        });
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
