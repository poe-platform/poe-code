import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Native FFmpeg's 8-bit planar negate is 255 - sample on selected planes.
// Alpha stays full resolution even when chroma is subsampled.
for (const [format, width, height] of [
  ["yuva420p", 8, 8], ["yuva444p", 8, 8], ["yuva420p", 5, 3], ["yuv444p", 8, 8]
] as const) {
  const alpha = format !== "yuv444p";
  const frames = Array.from({ length: 2 }, (_, t) =>
    Array.from({ length: alpha ? 4 : 3 }, (_, plane) => {
      const chroma = format === "yuva420p" && (plane === 1 || plane === 2);
      const w = chroma ? Math.ceil(width / 2) : width;
      const h = chroma ? Math.ceil(height / 2) : height;
      return Buffer.from(Array.from({ length: w * h }, (_, i) =>
        (7 * (i % w) + 11 * Math.floor(i / w) + 19 * t + 47 * plane) % 256));
    }));
  const input = Buffer.concat(frames.flat());
  for (const [filter, selected] of [
    ["null", []],
    ["negate", [0, 1, 2]],
    ["negate=components=y", [0]],
    ["negate=components=u+v", [1, 2]],
    ["negate=components=none", []],
    ["negate,negate", []],
    ...(alpha ? [["negate=components=a", [3]], ["negate=components=y+a", [0, 3]]] as const : [])
  ] as const) {
    it(`${format} ${width}x${height} preserves every plane with ${filter}`, async () => {
      const expected = Buffer.concat(frames.flatMap(planes => planes.map((bytes, plane) =>
        (selected as readonly number[]).includes(plane) ? bytes.map(value => 255 - value) : bytes)));
      const volume = Volume.fromJSON({ "/in.raw": input });
      const output: Buffer[] = [];
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in.raw",
          "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "pipe:1"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes: Uint8Array) { output.push(Buffer.from(bytes)); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(Buffer.concat(output).toString("hex"), expected.toString("hex"));
    });
  }
}
