import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// Recorded FFmpeg 5.1.4 Wasm results: three 4x2 frames at 4 fps.
const samples = [
  {
    format: "yuva420p",
    input: "003c86de44b83aca47838ecad5115bb3198d0f9f1d59a3fb61d557e764a0abe7f22e78d036aa2cbc3a76c0187ef2740481bdc8040f4b95ed53c749d9",
    expected: "003c86de44b83aca80808080d5115bb3198d0f9f1d59a3fb61d557e780808080f22e78d036aa2cbc3a76c0187ef27404808080800f4b95ed53c749d9"
  },
  {
    format: "yuva444p",
    input: "003c86de44b83aca4783cd258bff81118eca146cd246c858d5115bb3198d0f9f1d59a3fb61d557e764a0ea42a81c9e2eabe73189ef63e575f22e78d036aa2cbc3a76c0187ef2740481bd075fc539bb4bc8044ea60c8002920f4b95ed53c749d9",
    expected: "003c86de44b83aca80808080808080808080808080808080d5115bb3198d0f9f1d59a3fb61d557e780808080808080808080808080808080f22e78d036aa2cbc3a76c0187ef27404808080808080808080808080808080800f4b95ed53c749d9"
  }
];

for (const sample of samples) {
  for (const [width, height] of [[4, 2], [5, 3]] as const) {
    test(`bundled ffmpeg desaturates three ${sample.format} ${width}x${height} frames without changing Y or alpha`, async t => {
      let input = Buffer.from(sample.input, "hex");
      let expected = Buffer.from(sample.expected, "hex");
      if (width === 5) {
        const fullPlaneSize = width * height;
        const chromaSize = sample.format === "yuva420p"
          ? Math.ceil(width / 2) * Math.ceil(height / 2) : fullPlaneSize;
        const frames = Array.from({ length: 3 }, (_, frame) => {
          const y = Buffer.from(Array.from({ length: fullPlaneSize }, (_, i) => (i * 43 + frame * 59) % 256));
          const uv = Buffer.from(Array.from({ length: chromaSize * 2 }, (_, i) => (i * 71 + frame * 31) % 256));
          const alpha = Buffer.from(Array.from({ length: fullPlaneSize }, (_, i) => (i * 17 + frame * 101) % 256));
          return {
            input: Buffer.concat([y, uv, alpha]),
            expected: Buffer.concat([y, Buffer.alloc(chromaSize * 2, 128), alpha])
          };
        });
        input = Buffer.concat(frames.map(frame => frame.input));
        expected = Buffer.concat(frames.map(frame => frame.expected));
      }
      const fs = await fixture({ "/in": input });
      t.after(() => fs.destroy());
      for (const [filter, output] of [["null", input], ["hue=s=0", expected]] as const) {
        const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo",
          "-pixel_format", sample.format, "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in",
          "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", sample.format, "-f", "rawvideo", "/out"],
        { fs, cwd: "/", commands: [createFfmpegCommand()] });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), output, filter);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    });
  }
}
