import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-yuva422p-output.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output: subsample chroma horizontally and retain full alpha.
for (const fixture of cases) {
  it(`bundled ffmpeg writes exact YUVA422P planes for ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const input = Buffer.from(fixture.input, "hex");
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
          "-video_size", "8x6", "-framerate", "4", "-i", "/in", "-vf", "null",
          "-vsync", "0", "-pix_fmt", "yuva422p", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length / 192 * 144);
      assert.equal(output.toString("hex"), fixture.output);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
