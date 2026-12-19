import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Two asymmetric frames. The 4x4 reductions are recorded FFmpeg 5.1.4 WASM
// outputs, independently qualified against n7.0.2 libswscale arithmetic.
const reductions = [
  {
    width: 4, height: 4,
    rgb: "6e4f305d3e9fe142a32b8cedee4fb03899fa7051b251b293",
    rgba: "6e4f30dd5d3e9f26e142a3042b8ced4eee4fb0113899fa5b7051b23951b29384"
  },
  {
    // FFmpeg n8.0.1 libswscale/utils.c disables input chroma halving for odd
    // source widths. Point sampling selects columns 1,3 and rows 0,2; RGB
    // remains unchanged and the full-chroma output rounds alpha separately.
    width: 5, height: 3,
    rgb: "2586e76fd03197f859e142a35abb1ca40566cc2d8e1677d8",
    rgba: "2586e7486fd0319397f859bbe142a3045abb1c7da40566c8cc2d8ef01677d839"
  }
];

for (const { width, height, rgb, rgba } of reductions) {
  for (const format of ["rgb24", "rgba", "opaque rgba"]) {
    const channels = format === "rgb24" ? 3 : 4;
    const input = Buffer.from(Array.from({ length: 2 * width * height }, (_, index) => {
      const red = (index % (width * height) * 37 + Math.floor(index / (width * height)) * 53) % 256;
      const pixel = [red, (red + 97) % 256, (red + 194) % 256];
      if (channels === 4) pixel.push(format === "opaque rgba" ? 255 : (red + 35) % 256);
      return pixel;
    }).flat());
    const reduced = format === "rgba" ? Buffer.from(rgba, "hex") : format === "rgb24"
      ? Buffer.from(rgb, "hex")
      : Buffer.from(Array.from(Buffer.from(rgb, "hex")).flatMap((value, index) => index % 3 === 2 ? [value, 255] : [value]));
    const cases = [{ name: "reduction", outputWidth: 2, outputHeight: 2, expected: reduced }];
    if (width === 4 && format !== "rgba") {
      cases.push({ name: "identity", outputWidth: width, outputHeight: height, expected: input });
      // Native point sampling repeats columns twice and selects rows 0,1,1,2,3,3.
      cases.push({ name: "enlargement", outputWidth: 8, outputHeight: 6, expected: Buffer.concat(
        [0, 1].flatMap(frame => [0, 1, 1, 2, 3, 3].flatMap(y =>
          [0, 0, 1, 1, 2, 2, 3, 3].map(x => {
            const offset = (frame * width * height + y * width + x) * channels;
            return input.subarray(offset, offset + channels);
          })))
      ) });
    }
    for (const { name, outputWidth, outputHeight, expected } of cases) {
      it(`bundled ffmpeg preserves native ${format} chroma for ${width}x${height} ${name}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const errors: Uint8Array[] = [];
        try {
          await writeFuseFile(fs, "/in.raw", input);
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", channels === 3 ? "rgb24" : "rgba",
              "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in.raw",
              "-vf", `scale=${outputWidth}:${outputHeight}:flags=neighbor`, "-fps_mode", "passthrough",
              "-pix_fmt", channels === 3 ? "rgb24" : "rgba", "-f", "rawvideo", "/out.raw"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          });
          assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
          assert.equal(Buffer.concat(errors).toString(), "");
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
