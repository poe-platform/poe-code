import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

for (const [format, channels] of [["rgb48le", 3], ["rgba64le", 4]] as const) {
  for (const [width, height] of [[6, 4], [5, 3]] as const) {
    for (const filter of ["null", "transpose=0", "transpose=1", "transpose=2", "transpose=3",
      "transpose=1,transpose=2", "transpose=1,reverse,transpose=2"]) {
      for (const source of ["/in.raw", "pipe:0"]) {
        it(`${filter} preserves ${width}x${height} ${format} words from ${source}`, async () => {
          const stride = channels * 2;
          const frameBytes = width * height * stride;
          const input = Buffer.alloc(3 * frameBytes);
          for (let sample = 0; sample < input.length / 2; sample++) {
            input.writeUInt16LE((0x1234 + 317 * sample) % 65536, sample * 2);
          }
          const original = Buffer.from(input);
          const direction = ["transpose=0", "transpose=1", "transpose=2", "transpose=3"].indexOf(filter);
          const outputWidth = direction < 0 ? width : height;
          const outputHeight = direction < 0 ? height : width;
          const expected = Buffer.alloc(input.length);
          // Read original pixel ranges in output order, without decoding samples.
          for (let frame = 0; frame < 3; frame++) {
            const inputFrame = filter.includes("reverse") ? 2 - frame : frame;
            for (let y = 0; y < outputHeight; y++) for (let x = 0; x < outputWidth; x++) {
              const inputX = direction < 0 ? x : direction >= 2 ? width - 1 - y : y;
              const inputY = direction < 0 ? y : direction % 2 === 1 ? height - 1 - x : x;
              const offset = inputFrame * frameBytes + (inputY * width + inputX) * stride;
              expected.set(input.subarray(offset, offset + stride), frame * frameBytes + (y * outputWidth + x) * stride);
            }
          }
          const volume = Volume.fromJSON({ "/in.raw": input });
          const errors: Uint8Array[] = [];
          const reads: Uint8Array[] = [];
          const result = await executeWithVolume(createFfmpegCommand(), {
            args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
              "-video_size", `${width}x${height}`, "-framerate", "4", "-i", source, "-vf", filter,
              "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
            command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {
              if (source === "pipe:0") {
                for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
              }
            })(),
            stdout: { async write() {} },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          }, volume, memory => observeFiles(memory, { read(path, bytes) {
            if (path !== "/in.raw") return bytes;
            const copy = Buffer.from(bytes);
            reads.push(copy);
            return copy;
          } }));
          assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
          assert.deepEqual(volume.readFileSync("/out.raw"), expected);
          assert.deepEqual(input, original, "stdin bytes remain unchanged");
          assert.deepEqual(volume.readFileSync("/in.raw"), original);
          if (source === "/in.raw") assert.ok(reads.length > 0);
          for (const bytes of reads) assert.deepEqual(bytes, original, "borrowed input remains unchanged");
        });
      }
    }
  }
}
