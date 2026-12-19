import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 fixture: RGB pixels or three full-resolution YUV planes.
const input = Buffer.from(
  "437dc10f67c935ab2bb549e78f41fdc3936d513f3739455b7ba5d9175fb10d73e35de16f07a9550bcb9569472f211d23", "hex"
);

for (const format of ["rgb24", "yuv444p"]) {
  for (const complex of [false, true]) {
    for (const eye of complex ? ["ml", "mr"] : ["ml", "mr", null]) {
      test(`bundled stereo3d above-below ${format} ${eye ?? "identity control"} (complex=${complex})`, async () => {
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/in", input);
          let stderr = "";
          const filter = `${eye ? `stereo3d=in=abl:out=${eye}` : "null"},showinfo`;
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", format,
              "-video_size", "4x4", "-framerate", "1", "-i", "/in",
              ...(complex ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
              "-pix_fmt", format, "-vsync", "0", "-bitexact", "-f", "rawvideo", "/out"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          // Left eye is the top half, right eye the bottom, independently in each plane.
          const start = eye === "mr" ? 8 : 0;
          const expected = eye === null ? input : format === "rgb24"
            ? input.subarray(start * 3, start * 3 + 24)
            : Buffer.concat([0, 16, 32].map(plane => input.subarray(plane + start, plane + start + 8)));
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
          const frameInfo = stderr.split("\n").find(line => line.includes("showinfo") && line.includes(" n:"));
          assert.ok(frameInfo?.includes(` s:4x${eye === null ? 4 : 2} `), stderr);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
