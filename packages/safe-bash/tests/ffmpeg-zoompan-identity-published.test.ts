import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Six 32x24 YUV444 frames, including out-of-range luma and saturated chroma
// that cannot survive a YUV -> RGBA -> YUV round trip.
const frames = Array.from({ length: 6 }, (_, frame) => Buffer.from(
  Array.from({ length: 32 * 24 * 3 }, (_, sample) =>
    (sample % 32 * 13 + Math.floor(sample % 768 / 32) * 169 + Math.floor(sample / 768) * 71 + frame * 67) % 256)));

for (const [duration, fps] of [[1, 25], [2, 25], [1, 2]] as const) {
  it(`bundled identity zoompan preserves native YUV444 samples and timing at d=${duration}:fps=${fps}`, async () => {
    const input = Buffer.concat(frames);
    const expected = frames.flatMap(frame => Array.from({ length: duration }, () => frame));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      const command = createFfmpegCommand();
      for (const format of ["rawvideo", "framehash"]) {
        let stderr = "";
        const result = await command.execute({
          command: "ffmpeg", fs,
          args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "32x24",
            "-framerate", "25", "-i", "/in", "-vf", `zoompan=z=1:d=${duration}:s=32x24:fps=${fps}`,
            "-vsync", "0", "-f", format, `/out.${format}`],
          cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
          assert.ok(lines.includes("#dimensions 0: 32x24"));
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
