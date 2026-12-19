import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 vf_eq.h process_c reference bytes for three 4x2 frames.
// Input byte i is (23*i+7)%256; only the eight Y bytes in each frame change.
for (const [format, frameBytes, bright, contrast] of [
  ["gray", 8, "465d748ba2b9d0e7feffff435a71889fb6cde4fbffff4057", "00000e31537698bbddffff00000a2c4f7194b6d9fbff0000"],
  ["yuv420p", 12, "465d748ba2b9d0e75a71889fb6cde4fb6e859cb3cae1f8ff", "00000e31537698bb000a2c4f7194b6d905284a6d8fb2d4f7"],
  ["yuv422p", 16, "465d748ba2b9d0e7b6cde4fbffff4057ffff546b8299b0c7", "00000e31537698bb7194b6d9fbff0000ffff00012346688b"],
  ["yuv444p", 24, "465d748ba2b9d0e76e859cb3cae1f8ff96adc4dbf2ffffff", "00000e31537698bb05284a6d8fb2d4f7416486a9cbeeffff"]
] as const) {
  for (const source of ["/in.raw", "pipe:0"]) {
    test(`bundled ffmpeg eq preserves ${format} chroma from ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Uint8Array.from({ length: frameBytes * 3 }, (_, i) => (23 * i + 7) % 256);
      try {
        if (source === "/in.raw") await writeFuseFile(fs, source, input);
        for (const [filter, luma] of [
          ["null", undefined],
          ["eq=brightness=0:contrast=1:saturation=1:gamma=1:gamma_r=1:gamma_g=1:gamma_b=1:gamma_weight=1", undefined],
          ["eq=brightness=0.25", bright],
          ["eq=contrast=1.5", contrast]
        ] as const) {
          const expected = input.slice();
          if (luma) {
            const values = Buffer.from(luma, "hex");
            for (let frame = 0; frame < 3; frame++) expected.set(values.subarray(frame * 8, frame * 8 + 8), frame * frameBytes);
          }
          const errors: Uint8Array[] = [];
          let reserved = 0;
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", format,
              "-video_size", "4x2", "-framerate", "4", "-i", source, "-vf", filter,
              "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {
              if (source === "pipe:0") {
                for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
              }
            })(),
            stdout: { async write() {} },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } },
            memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
          });
          assert.equal(result.exitCode, 0, `${filter}: ${Buffer.concat(errors).toString()}`);
          assert.equal(reserved, 0, "command releases its memory reservation");
          assert.deepEqual(await readFuseFile(fs, "/out.raw"), expected, filter);
        }
        if (source === "/in.raw") assert.deepEqual(await readFuseFile(fs, source), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
