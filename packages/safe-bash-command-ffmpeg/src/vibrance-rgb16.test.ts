import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./vibrance-rgb16-reference.json" with { type: "json" };

// Three 3x2 frames recorded with @ffmpeg/core 0.12.10 (FFmpeg 5.1.4 WASM).
function encode(hex: string, format: string): Buffer {
  let bytes = Buffer.from(hex, "hex");
  if (format.startsWith("rgb48")) {
    bytes = Buffer.concat(Array.from({ length: bytes.length / 8 }, (_, pixel) => bytes.subarray(pixel * 8, pixel * 8 + 6)));
  }
  return format.endsWith("be") ? bytes.swap16() : bytes;
}

for (const format of ["rgb48le", "rgb48be", "rgba64le", "rgba64be"]) {
  for (const [filter, expected] of [
    ["null", reference.source],
    ["vibrance", reference.default],
    ["vibrance=intensity=0.7", reference.positive],
    ["vibrance=intensity=-0.8", reference.negative],
    ["vibrance=intensity=-0.8:alternate=1", reference.alternate],
    ["vibrance=intensity=0.7:rbal=0.5:gbal=-0.2:bbal=1.8:rlum=0.3:glum=0.6:blum=0.1", reference.balanced],
    ["vibrance=intensity=0.7,vibrance", reference.chain]
  ] as const) {
    it(`retains full-depth ${format} color and alpha through ${filter}`, async () => {
      const input = encode(reference.source, format);
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", "3x2", "-framerate", "4",
          "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), encode(expected, format));
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}
