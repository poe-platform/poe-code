import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 5.1.4 recordings: two 4x4 frames become two 2x8 frames at 5 fps.
for (const [pixelFormat, input, expected, checksums] of [
  ["rgb24",
    "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a75404b5647525d4e596455606b535e695a6570616c7768737e66717c6d7883747f8a7b869179848f808b9687929d8e99a4",
    "111c2718232e242f3a2b364137424d3e49544a5560515c671f2a3526313c323d4839444f45505b4c576258636e5f6a75404b5647525d535e695a657066717c6d788379848f808b964e596455606b616c7768737e747f8a7b869187929d8e99a4",
    [0x07030c90, 0xdeeb1560]],
  ["gbrp",
    "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f4b5259605e656c7371787f86848b9299565d646b6970777e7c838a918f969da440474e55535a6168666d747b7980878e",
    "1c232f364249555c2a313d445057636a272e3a414d546067353c484f5b626e751118242b373e4a511f263239454c585f4b525e657178848b59606c737f869299565d69707c838f96646b777e8a919da44047535a666d79804e556168747b878e",
    [0x305b0c90, 0x08521560]]
] as const) {
  for (const format of ["rawvideo", "framecrc"]) {
    it(`stereo3d sbsl:abl preserves ${pixelFormat} samples and timing in ${format}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
        maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
      } }), {
        command: "ffmpeg",
        args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
          "-s", "4x4", "-r", "5", "-i", "/in", "-vf",
          format === "rawvideo" ? "stereo3d=in=sbsl:out=abl" : "stereo3d=sbsl:abl",
          "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      if (format === "rawvideo") {
        assert.deepEqual(output, Buffer.from(expected, "hex"));
      } else {
        const lines = output.toString().trim().split("\n");
        assert.ok(lines.includes("#dimensions 0: 2x8"), output.toString());
        assert.ok(lines.includes("#tb 0: 1/5"), output.toString());
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
          checksums.map((checksum, index) => [0, index, index, 1, 48, checksum]));
      }
    });
  }
}

for (const [width, memory, filter, error] of [
  [4, 300, "null", ""],
  [4, 300, "stereo3d=sbsl:abl", "maxMemoryBytes"],
  [3, 65536, "stereo3d=sbsl:abl", "input width must be even"]
] as const) {
  it(`${filter} with width ${width} and memory ${memory} ${error || "succeeds"}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(width * 4 * 3), "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: memory } }), {
      command: "ffmpeg",
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x4`,
        "-r", "5", "-i", "/in", "-vf", filter, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, error ? 1 : 0, stderr);
    if (error) {
      assert.ok(stderr.includes(error), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "keep");
    }
  });
}
