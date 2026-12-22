import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: rawvideo offsets round to the input clock, with ties away from zero.
const unshifted = [31, 54, 77, 100, 100, 100];
const delayed = [17, 31, 54, 77, 100, 100];
const advanced = [54, 77, 100, 100, 100, 100];
for (const input of ["main", "matte"]) {
  for (const [offset, expected] of [
    ["0.000001", unshifted], ["-0.000001", unshifted],
    ["0.124999", unshifted], ["-0.124999", unshifted],
    ["0.125000", input === "matte" ? delayed : advanced],
    ["-0.125000", input === "matte" ? advanced : delayed]
  ] as const) {
    it(`quantizes ${input} input offset ${offset} before alphamerge`, async () => {
      const rgba = (alpha: number) => Buffer.from(Array.from({ length: 16 }, () => [40, 80, 120, alpha]).flat());
      const volume = Volume.fromJSON({
        "/in": Buffer.concat(Array.from({ length: 6 }, () => rgba(17))),
        "/matte": Buffer.from([31, 54, 77, 100].flatMap(alpha => Array(16).fill(alpha)))
      });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "4x4",
          "-framerate", "4", "-itsoffset", input === "main" ? offset : "0", "-i", "/in",
          "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "4x4", "-framerate", "4",
          "-itsoffset", input === "matte" ? offset : "0", "-i", "/matte",
          "-filter_complex", "[0:v][1:v]alphamerge[v]", "-map", "[v]", "-fps_mode", "passthrough",
          "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), Buffer.concat(expected.map(rgba)));
    });
  }
}
