import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Each plane describes its byte stride and row count in a 4x4 raw frame.
for (const [format, depth, layout] of [
  ["yuva444p", 8, [[4, 4], [4, 4], [4, 4], [4, 4]]],
  ["yuv420p10le", 10, [[8, 4], [4, 2], [4, 2]]],
  ["rgba64le", 16, [[32, 4]]],
  ["yuv444p10le", 10, [[8, 4], [8, 4], [8, 4]]],
  ["gbrap", 8, [[4, 4], [4, 4], [4, 4], [4, 4]]]
] as const) {
  const input = format === "yuva444p"
    ? Buffer.from("437dc10f67c935ab2bb549e78f41fdc3936d513f3739455b7ba5d9175fb10d73e35de16f07a9550bcb9569472f211d23334d719fd71965bb1b85f977ff912dd3", "hex")
    : Buffer.alloc(layout.reduce((size, [stride, rows]) => size + stride * rows, 0));
  if (format !== "yuva444p") {
    for (let offset = 0; offset < input.length; offset += depth === 8 ? 1 : 2) {
      const sample = (67 + offset * 173) % 2 ** depth;
      if (depth === 8) input[offset] = sample;
      else input.writeUInt16LE(sample, offset);
    }
  }
  for (const field of ["null", "top", "bottom"] as const) {
    let offset = 0;
    const expected = field === "null" ? input : Buffer.concat(layout.flatMap(([stride, rows]) => {
      const plane = input.subarray(offset, offset + stride * rows);
      offset += plane.length;
      return Array.from({ length: rows / 2 }, (_, row) => {
        const start = (row * 2 + (field === "bottom" ? 1 : 0)) * stride;
        return plane.subarray(start, start + stride);
      });
    }));
    for (const option of ["-vf", "-filter_complex"]) {
      it(`preserves exact ${format} samples through ${option} ${field}`, async () => {
        const volume = Volume.fromJSON({ "/in": input });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "4x4", "-framerate", "1", "-i", "/in", option,
            field === "null" ? "null" : `field=type=${field}`,
            "-pix_fmt", format, "-vsync", "0", "-bitexact", "-f", "rawvideo", "/out"],
          command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(volume.readFileSync("/out"), expected);
      });
    }
  }
}
