import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 behavior: Y alone determines black intervals;
// saturated chroma and alpha must not change classification or output samples.
for (const [format, u, v, dark, light, duration] of [
  ["yuva444p", 16, 240, 16, 200, 0.5],
  ["yuva444p", 128, 128, 16, 200, 0.5],
  ["yuv444p", 16, 240, 16, 200, 0.5],
  ["yuva444p", 16, 240, 16, 200, 1],
  // Limited-range pix_th=0.1 includes floor(16 + 219 * 0.1) = 37.
  ["yuva444p", 16, 240, 37, 38, 0.5]
] as const) {
  test(`bundled blackdetect reads ${format} luma ${dark}/${light}, chroma ${u}/${v}, d=${duration}`, async () => {
    const input = Buffer.concat(Array.from({ length: 6 }, (_, frame) => Buffer.concat([
      Buffer.alloc(128, frame < 3 ? dark : light), Buffer.alloc(128, u), Buffer.alloc(128, v),
      ...(format === "yuva444p" ? [Buffer.alloc(128, 255)] : [])
    ])));
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "32x4", "-framerate", "4", "-i", "/in", "-vf",
          `blackdetect=d=${duration}:pix_th=0.1:pic_th=0.98,metadata=print`,
          "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      const reports = stderr.split("\n").flatMap(line => {
        const marker = ["frame:", "lavfi.black_", "black_start:"].find(value => line.includes(value));
        return marker ? [line.slice(line.indexOf(marker)).trimEnd()] : [];
      });
      assert.deepEqual(reports, [
        "frame:0    pts:0       pts_time:0", "lavfi.black_start=0",
        ...(duration <= 0.75 ? ["black_start:0 black_end:0.75 black_duration:0.75"] : []),
        "frame:3    pts:3       pts_time:0.75", "lavfi.black_end=0.75"
      ]);
    } finally {
      await fs.destroy();
    }
  });
}
