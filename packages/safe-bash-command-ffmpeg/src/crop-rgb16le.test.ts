import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

for (const [format, channels] of [
  ["rgb48le", 3], ["rgba64le", 4], ["rgb48be", 3], ["rgba64be", 4]
] as const) {
  for (const [width, height, order] of [
    [6, 4, [7, 8, 9, 10, 13, 14, 15, 16, 19, 20, 21, 22]],
    [5, 3, [6, 7, 8, 11, 12, 13]]
  ] as const) {
    for (const source of ["/in.raw", "pipe:0"]) {
      for (const filter of ["null", `crop=${width - 2}:${height - 1}:1:1`]) {
        it(`${filter} retains ${format} words from ${width}x${height} ${source}`, async () => {
          const stride = channels * 2;
          const input = Buffer.alloc(3 * width * height * stride);
          for (let i = 0; i < input.length / 2; i++) {
            const value = (0x1234 + 317 * i) % 65536;
            if (format.endsWith("le")) input.writeUInt16LE(value, i * 2);
            else input.writeUInt16BE(value, i * 2);
          }
          const original = Buffer.from(input);
          // Explicit pixel orders independently describe the rectangle in each frame.
          const expected = filter === "null" ? original : Buffer.concat(
            [0, 1, 2].flatMap(frame => order.map(pixel => {
              const start = (frame * width * height + pixel) * stride;
              return original.subarray(start, start + stride);
            })));
          const volume = Volume.fromJSON({ "/in.raw": input, "/out.raw": "KEEP" });
          const reads: [Uint8Array, Buffer][] = [];
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand(), {
            args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
              "-video_size", `${width}x${height}`, "-framerate", "4", "-i", source,
              "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", format,
              "-f", "rawvideo", "/out.raw"],
            cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {
              if (source === "pipe:0") {
                for (let offset = 0; offset < input.length; offset += 13) {
                  yield input.subarray(offset, offset + 13);
                }
              }
            })(),
            stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          } as never, volume, memory => observeFiles(memory, { read(_path, bytes) {
            reads.push([bytes, Buffer.from(bytes)]);
            return bytes;
          } }));
          assert.equal(result.exitCode, 0, stderr);
          const output = volume.readFileSync("/out.raw");
          assert.equal(output.length, expected.length);
          assert.deepEqual(output, expected);
          for (const [bytes, before] of reads) assert.deepEqual(Buffer.from(bytes), before);
          assert.deepEqual(input, original, "stdin input remains unchanged");
          assert.deepEqual(volume.readFileSync("/in.raw"), original, "file input remains unchanged");
        });
      }
    }
  }
}
