import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const format of ["yuv420p16le", "yuv444p16le"]) {
  for (const [width, height] of [[4, 2], [5, 3]] as const) {
    const lumaBytes = width * height * 2;
    const chromaBytes = format === "yuv420p16le" ? Math.ceil(width / 2) * Math.ceil(height / 2) * 2 : lumaBytes;
    const frameBytes = lumaBytes + chromaBytes * 2;
    const input = Buffer.alloc(frameBytes * 3);
    for (let sample = 0; sample < input.length / 2; sample++) {
      input.writeUInt16LE((0x1234 + sample * 317) % 65536, sample * 2);
    }
    for (const source of ["/in.raw", "pipe:0"]) {
      it(`bundled ffmpeg extracts full-depth ${format} planes at ${width}x${height} from ${source}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const original = Buffer.from(input);
        try {
          await writeFuseFile(fs, "/in.raw", input);
          for (const [plane, start, length] of [
            ["y", 0, lumaBytes], ["u", lumaBytes, chromaBytes], ["v", lumaBytes + chromaBytes, chromaBytes],
            ["null", 0, frameBytes]
          ] as const) {
            // Planar extraction copies the selected component bytes without range conversion.
            const expected = Buffer.concat([0, 1, 2].map(frame =>
              original.subarray(frame * frameBytes + start, frame * frameBytes + start + length)));
            const errors: Uint8Array[] = [];
            const output = `/${plane}.raw`;
            const result = await createFfmpegCommand().execute({
              command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
                "-video_size", `${width}x${height}`, "-framerate", "4", "-i", source,
                "-vf", plane === "null" ? "null" : `extractplanes=${plane}`, "-fps_mode", "passthrough",
                "-pix_fmt", plane === "null" ? format : "gray16le", "-f", "rawvideo", output],
              fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
              stdin: (async function* () {
                if (source === "pipe:0") {
                  for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
                }
              })(),
              stdout: { async write() {} },
              stderr: { async write(bytes) { errors.push(bytes.slice()); } }
            });
            assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
            assert.deepEqual(Buffer.from(await readFuseFile(fs, output)), expected, plane);
          }
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), original);
          assert.deepEqual(input, original);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
