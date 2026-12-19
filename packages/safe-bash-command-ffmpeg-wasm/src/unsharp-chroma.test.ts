import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

for (const [format, hsub, vsub, alpha] of [
  ["gray", 0, 0, false], ["yuv420p", 2, 2, false], ["yuv422p", 2, 1, false],
  ["yuv444p", 1, 1, false], ["yuva420p", 2, 2, true]
] as const) {
  for (const [width, height] of [[4, 4], [7, 5]] as const) {
    test(`unsharp preserves Y and alpha while independently filtering ${width}x${height} ${format} chroma`, async () => {
      const ySize = width * height;
      const cSize = hsub ? Math.ceil(width / hsub) * Math.ceil(height / vsub) : 0;
      const frameSize = ySize + 2 * cSize + (alpha ? ySize : 0);
      const input = Buffer.from(Array.from({ length: frameSize * 3 }, (_, i) => (i * 67 + i * i * 3) % 256));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in", input);
        let sharpened: Buffer | undefined;
        for (const options of [
          "la=0:cx=3:cy=5:ca=1",
          "luma_amount=0:chroma_msize_x=3:chroma_msize_y=5:chroma_amount=1",
          "la=0:cx=5:cy=3:ca=-0.5"
        ]) {
          const errors: Uint8Array[] = [];
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
              "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", `unsharp=${options}`,
              "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
            stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          });
          assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
          assert.equal(Buffer.concat(errors).toString(), "");
          const output = Buffer.from(await readFuseFile(fs, "/out"));
          assert.equal(output.length, input.length);
          for (let frame = 0; frame < 3; frame++) {
            const start = frame * frameSize;
            assert.deepEqual(output.subarray(start, start + ySize), input.subarray(start, start + ySize));
            if (cSize) {
              for (let plane = 0; plane < 2; plane++) {
                const offset = start + ySize + plane * cSize;
                assert.notDeepEqual(output.subarray(offset, offset + cSize), input.subarray(offset, offset + cSize));
              }
            }
            if (alpha) {
              const offset = start + ySize + 2 * cSize;
              assert.deepEqual(output.subarray(offset, offset + ySize), input.subarray(offset, offset + ySize));
            }
          }
          if (options.startsWith("luma_amount")) assert.deepEqual(output, sharpened);
          if (options.endsWith("ca=-0.5") && cSize) assert.notDeepEqual(output, sharpened);
          sharpened = output;
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
