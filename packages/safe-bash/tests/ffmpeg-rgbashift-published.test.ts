import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg shifts RGB channels with smear and wrap edges", async () => {
  const width = 8, height = 6, frames = 4;
  const input = Buffer.alloc(width * height * frames * 4);
  for (let t = 0; t < frames; t++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        for (let channel = 0; channel < 4; channel++) {
          input[((t * height + y) * width + x) * 4 + channel] = (13 * x + 29 * y + 37 * t + 53 * channel) % 256;
        }
      }
    }
  }
  // FFmpeg 7.0.2 recordings, independently checked with clamped/modulo RGB
  // sample maps. Alpha offsets are accepted; alpha output is not qualified.
  for (const [edge, digest] of [
    ["null", "5155939693910dd17dae9c9c7e50352d63b272621521774e8f898d62de37365e"],
    ["smear", "3bc35c347ac0e3a58becd960408060d0e9725bafbc639c65dbdd0cd3dd9c1091"],
    ["wrap", "c466c89914f240742ce7bd03723b62fe63bb4543b59329daf74dc923b332b3ea"]
  ]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const filter = edge === "null" ? "null" : `rgbashift=rh=2:rv=-1:gh=-1:gv=2:bh=1:bv=1:ah=-2:av=-1:edge=${edge}`;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`,
          "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length, edge);
      assert.equal(createHash("sha256").update(output.filter((_, index) => index % 4 < 3)).digest("hex"), digest, edge);
      if (edge === "null") assert.deepEqual(output, input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  }
});
