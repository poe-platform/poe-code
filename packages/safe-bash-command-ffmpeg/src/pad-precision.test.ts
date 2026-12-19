import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

for (const format of ["rgb48be", "rgb48le", "rgba64be", "rgba64le", "rgba"] as const) {
  const channels = format.startsWith("rgb48") ? 3 : 4;
  const sampleBytes = format === "rgba" ? 1 : 2;
  const stride = channels * sampleBytes;
  const input = Buffer.alloc(4 * stride);
  for (let pixel = 0; pixel < 4; pixel++) {
    for (let channel = 0; channel < channels; channel++) {
      const sample = [0x1234, 0x4567, 0x89ab, 0x3456][channel]! + pixel;
      if (format.endsWith("le")) input.writeUInt16LE(sample, pixel * stride + channel * 2);
      else if (sampleBytes === 2) input.writeUInt16BE(sample, pixel * stride + channel * 2);
      else input[pixel * stride + channel] = sample & 255;
    }
  }
  const border = Buffer.from(channels === 3 ? "121234345656"
    : sampleBytes === 2 ? "1212343456568080" : "12345680", "hex");
  const padded = Buffer.concat([
    border, border, border, border,
    border, input.subarray(0, 2 * stride), border,
    border, input.subarray(2 * stride), border,
    border, border, border, border
  ]);
  for (const [filter, expected] of [
    ["null", input],
    ["pad=iw:ih", input],
    ["pad=4:4:1:1,crop=2:2:1:1", input],
    ["pad=iw+4:ih+2:2:1,crop=iw-4:ih-2:2:1", input],
    ["pad=4:4:1:1:0x12345680", padded],
    ["crop=1:1:1:1", input.subarray(3 * stride)]
  ] as const) {
    it(`preserves exact ${format} samples through ${filter}`, async () => {
      const volume = Volume.fromJSON({ "/in.raw": input, "/out.raw": "KEEP" });
      const errors: Uint8Array[] = [];
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "2x2", "-framerate", "4", "-i", "/in.raw", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
        cwd: "/", env: {}, signal: new AbortController().signal,

        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(volume.readFileSync("/out.raw"), expected);
    });
  }
}

for (const format of ["rgb48be", "rgb48le", "rgba64be", "rgba64le"] as const) {
  const channels = format.startsWith("rgb48") ? 3 : 4;
  const stride = channels * 2;
  for (const [width, height, pipe] of [[6, 4, false], [5, 3, true]] as const) {
    const input = Buffer.alloc(width * height * stride * 3);
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    for (let sample = 0; sample < input.length / 2; sample++) {
      view.setUint16(sample * 2, (0x1234 + sample * 317) % 65536, format.endsWith("le"));
    }
    for (const color of [undefined, "black", "0x12345680"] as const) {
      const outputWidth = width + (color ? 4 : 0);
      const outputHeight = height + (color ? 2 : 0);
      const filter = color ? `pad=iw+4:ih+2:2:1:${color}` : "pad=iw:ih";
      // FFmpeg drawutils expands each 8-bit color component to a 16-bit word.
      // Each border word has equal bytes, independent of the source byte order.
      const border = Buffer.from((color === "0x12345680" ? [0x12, 0x34, 0x56, 0x80] : [0, 0, 0, 255])
        .slice(0, channels).flatMap(component => [component, component]));
      const expected = Buffer.alloc(outputWidth * outputHeight * stride * 3).fill(border);
      for (let frame = 0; frame < 3; frame++) {
        for (let row = 0; row < height; row++) {
          const start = (frame * height + row) * width * stride;
          const destination = ((frame * outputHeight + row + (color ? 1 : 0)) * outputWidth + (color ? 2 : 0)) * stride;
          input.copy(expected, destination, start, start + width * stride);
        }
      }
      it(`preserves three ${width}x${height} ${format} frames through ${filter} from ${pipe ? "13-byte stdin" : "file"}`, async () => {
        const volume = Volume.fromJSON({ "/in.raw": input });
        const errors: Uint8Array[] = [];
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", `${width}x${height}`, "-framerate", "4", "-i", pipe ? "pipe:0" : "/in.raw",
            "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
          command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {
            if (pipe) for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
          })(),
          stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } }
        } as never, volume);
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.deepEqual(volume.readFileSync("/out.raw"), expected);
        assert.deepEqual(volume.readFileSync("/in.raw"), input);
      });
    }
  }
}
