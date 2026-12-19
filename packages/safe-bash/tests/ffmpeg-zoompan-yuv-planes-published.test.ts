import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Saturated chroma, swapped chroma, and a neutral control. Each plane must
// remain constant through cropping and bicubic resizing, without an RGB round trip.
const colors = [[90, 16, 240], [90, 240, 16], [90, 128, 128]];
const input = Buffer.concat(colors.flatMap(planes => planes.map(value => Buffer.alloc(64, value))));

for (const [zoom, x, y, width, height, duration, fps] of [
  [1, 0, 0, 10, 8, 1, 4],
  [1.5, 2, 0, 8, 8, 1, 4],
  [1.5, 0, 2, 8, 8, 2, 7],
  [1.5, 2, 2, 10, 6, 2, 4]
] as const) {
  const filter = `zoompan=z=${zoom}:x=${x}:y=${y}:d=${duration}:s=${width}x${height}:fps=${fps}`;
  it(`bundled ${filter} preserves independent YUV444 planes and timing`, async () => {
    const expected = colors.flatMap(planes => Array.from({ length: duration }, () =>
      Buffer.concat(planes.map(value => Buffer.alloc(width * height, value)))));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      const command = createFfmpegCommand();
      for (const format of ["rawvideo", "framehash"]) {
        let stderr = "";
        const result = await command.execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "8x8",
            "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
            "-pix_fmt", "yuv444p", "-f", format, `/out.${format}`],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, `/out.${format}`));
        if (format === "rawvideo") {
          assert.deepEqual(output, Buffer.concat(expected));
        } else {
          const lines = output.toString().trim().split("\n");
          assert.ok(lines.includes(`#tb 0: 1/${fps}`));
          assert.ok(lines.includes(`#dimensions 0: ${width}x${height}`));
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())),
            expected.map((frame, index) => ["0", String(index), String(index), "1", String(frame.length),
              createHash("sha256").update(frame).digest("hex")]));
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
