import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// Byte-exact FFmpeg 5.1.4 (@ffmpeg/core 0.12.10) references: three-frame
// default samples and individual plane thresholds, including every border pixel.
const samples: { format: string; size: string; input: string; outputs: Record<string, string> }[] = [
  {
    format: "gbrap", size: "3x3",
    input: "003c86de44b83aca684783cd258bff8111af8eca146cd246c858f6d5115bb3198d0f9f3d1d59a3fb61d557e78564a0ea42a81c9e2eccabe73189ef63e57513f22e78d036aa2cbc5a3a76c0187ef27404a281bd075fc539bb4be9c8044ea60c800292300f4b95ed53c749d977",
    outputs: { inflate: "4a6486de78b899ca9a718bcd608bff8184afb8caa4a7d29ec8abf6d5795bb36d8d6e9f6f6781a3fb95d5b6e7b78ea0ea7da8949e81ccd5e7c1c4ef9be58885f29678d08aaa8bbc8c647ec0537ef27477a2abbd979ac591bb9ee9c86c4ea66080619262597395ed87c7a8d9a9" }
  },
  {
    format: "gbrp", size: "3x3",
    input: "003c86de44b83aca684783cd258bff8111af8eca146cd246c858f61d59a3fb61d557e78564a0ea42a81c9e2eccabe73189ef63e575133a76c0187ef27404a281bd075fc539bb4be9c8044ea60c80029230",
    outputs: { inflate: "4a6486de78b899ca9a718bcd608bff8184afb8caa4a7d29ec8abf66781a3fb95d5b6e7b78ea0ea7da8949e81ccd5e7c1c4ef9be58885647ec0537ef27477a2abbd979ac591bb9ee9c86c4ea66080619262" }
  },
  {
    format: "gray16le", size: "3x3",
    input: "00003c008600de004401b8013a02ca0268031d005900a300fb006101d5015702e70285033a007600c00018017e01f20174020403a203",
    outputs: { inflate: "8a00a400b60059017801b8013a02ca026803a700c100d30076019501d5015702e7028503c400de00f0009301b201f20174020403a203" }
  },
  {
    format: "gbrap", size: "4x4",
    input: "29558fd72d91038311ad570fd5a98b7b79859fc7fd4193f361dd67ffa5591bebc9b5afb7cdf12363b10d77ef7509ab5b19e5bfa79da1b3d3013d87df45b93bcb",
    outputs: {
      "inflate=threshold0=11:threshold1=0:threshold2=0:threshold3=0": "34558fd738910e831cad621ad5a98b7b79859fc7fd4193f361dd67ffa5591bebc9b5afb7cdf12363b10d77ef7509ab5b19e5bfa79da1b3d3013d87df45b93bcb",
      "inflate=threshold0=0:threshold1=13:threshold2=0:threshold3=0": "29558fd72d91038311ad570fd5a98b7b81909fc7fd4ea0f36edd74ffa56628ebc9b5afb7cdf12363b10d77ef7509ab5b19e5bfa79da1b3d3013d87df45b93bcb",
      "inflate=threshold0=0:threshold1=0:threshold2=17:threshold3=0": "29558fd72d91038311ad570fd5a98b7b79859fc7fd4193f361dd67ffa5591bebc9b5afb7cdf13474b11e77ef751aab6c19e5bfa79da1b3d3013d87df45b93bcb",
      "inflate=threshold0=0:threshold1=0:threshold2=0:threshold3=19": "29558fd72d91038311ad570fd5a98b7b79859fc7fd4193f361dd67ffa5591bebc9b5afb7cdf12363b10d77ef7509ab5b2ce5bfba9da1b3d314509adf58b94ecb"
    }
  },
  {
    format: "gray", size: "4x4",
    input: "29558fd72d91038311ad570fd5a98b7b",
    outputs: {
      "inflate=threshold0=11:threshold1=0:threshold2=0:threshold3=0": "34558fd738910e831cad621ad5a98b7b"
    }
  },
  {
    format: "yuv444p", size: "4x4",
    input: "29558fd72d91038311ad570fd5a98b7b79859fc7fd4193f361dd67ffa5591bebc9b5afb7cdf12363b10d77ef7509ab5b",
    outputs: {
      "inflate=threshold0=11:threshold1=0:threshold2=0:threshold3=0": "34558fd738910e831cad621ad5a98b7b79859fc7fd4193f361dd67ffa5591bebc9b5afb7cdf12363b10d77ef7509ab5b"
    }
  }
];

for (const { format, size, input, outputs } of samples) {
  for (const [filter, expected] of Object.entries({ ...outputs, null: input, "inflate=0:0:0:0": input })) {
    test(`bundled ffmpeg ${filter} preserves ${format} depth and planes at ${size}`, async t => {
      const bytes = Buffer.from(input, "hex");
      const fs = await fixture({ "/in": bytes });
      t.after(() => fs.destroy());
      const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
      { fs, cwd: "/", commands: [createFfmpegCommand()] });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), bytes);
    });
  }
}
