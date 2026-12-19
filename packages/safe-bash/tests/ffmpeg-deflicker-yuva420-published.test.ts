import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded from FFmpeg n7.0.2 vf_deflicker.c with binary32 arithmetic.
// Only luma changes; compare every chroma and alpha byte against the input.
for (const [width, height, count, size, corrected] of [
  [4, 2, 3, 2, {
    am: "011f3d5b7896b4d25a6b7c8c9daebfd0b7c8d9eafb0e1f30",
    hm: "0119324a627a93ab5a6b7c8c9daebfcfb7c8d9eafb0e1f30",
    qm: "0122426383a3c4e45a6b7c8d9daebfd0b7c8d9eafb0e1f30"
  }],
  [5, 3, 1, 5, {
    am: "0003070a0d1114181b1e2225292c2f",
    hm: "000000000000000000000000000000",
    qm: "00080f171e262e353d444c545b636a"
  }],
  [5, 3, 3, 5, {
    am: "000b16202b36414b56616c76818c9639434e58636d78828d97040f1a242f4950565d64050c131a20272e353c42",
    hm: "000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
    qm: "000e1c2a384654616f7d8b99a7b5c349576472808d9ba8b6c40614212f3c737e89939e08131e29333e49545e69"
  }]
] as const) {
  for (const [mode, lumaHex] of Object.entries(corrected)) {
    test(`bundled deflicker preserves YUVA420 chroma and alpha (${width}x${height}, ${count} frames, ${mode}, window ${size})`, async () => {
      const lumaSize = width * height;
      const chromaSize = Math.ceil(width / 2) * Math.ceil(height / 2);
      const frameSize = 2 * lumaSize + 2 * chromaSize;
      const input = Buffer.concat(Array.from({ length: count }, (_, frame) =>
        Buffer.concat([lumaSize, chromaSize, chromaSize, lumaSize].map((length, plane) =>
          Buffer.from(Array.from({ length }, (_, i) => 1 + (i * 17 + plane * 43 + frame * 91) % 254))
        ))
      ));
      const luma = Buffer.from(lumaHex, "hex");
      assert.equal(luma.length, count * lumaSize);
      const expected = Buffer.from(input);
      for (let frame = 0; frame < count; frame++) {
        expected.set(luma.subarray(frame * lumaSize, (frame + 1) * lumaSize), frame * frameSize);
      }
      for (const bypass of [0, 1]) {
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/in.raw", input);
          const errors: Uint8Array[] = [];
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg",
            args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuva420p",
              "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in.raw",
              "-vf", `deflicker=size=${size}:mode=${mode}:bypass=${bypass}`,
              "-fps_mode", "passthrough", "-pix_fmt", "yuva420p", "-f", "rawvideo", "/out.raw"],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(),
            stdout: { async write() {} },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          });
          assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), bypass ? input : expected);
        } finally {
          await fs.destroy();
        }
      }
    });
  }
}
