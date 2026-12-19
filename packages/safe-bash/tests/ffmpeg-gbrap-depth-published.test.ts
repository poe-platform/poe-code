import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 pixdesc.c: G, B, R, A planes contain 16-bit words.
// Three 4x2 frames toggle R/G/B/A with bits 0/1/2/3 of the global pixel index.
for (const depth of [10, 12, 14, 16]) {
  for (const endian of ["le", "be"]) {
    const format = `gbrap${depth}${endian}`;
    const input = Buffer.alloc(192);
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    for (let frame = 0; frame < 3; frame++) {
      for (const [plane, bit] of [1, 2, 0, 3].entries()) {
        for (let pixel = 0; pixel < 8; pixel++) {
          const value = ((frame * 8 + pixel) >> bit) & 1 ? 2 ** depth - 1 : 0;
          view.setUint16(frame * 64 + plane * 16 + pixel * 2, value, endian === "le");
        }
      }
    }
    for (const source of ["/in.raw", "pipe:0"]) {
      test(`bundled ffmpeg decodes three ${format} frames from ${source}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const errors: Uint8Array[] = [];
        let reserved = 0;
        let peak = 0;
        try {
          if (source === "/in.raw") await writeFuseFile(fs, source, input);
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
              "-video_size", "4x2", "-framerate", "4", "-i", source, "-vf", "null",
              "-fps_mode", "passthrough", "-pix_fmt", "rgba64le", "-f", "rawvideo", "/out.raw"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {
              if (source === "pipe:0") {
                for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
              }
            })(),
            stdout: { async write() {} },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } },
            memoryBudget: { reserve(bytes) {
              reserved += bytes;
              peak = Math.max(peak, reserved);
              return () => { reserved -= bytes; };
            } }
          });
          assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
          assert.equal(Buffer.concat(errors).toString(), "");
          assert.ok(peak > 0, "runtime reserves working memory");
          assert.equal(reserved, 0, "runtime releases working memory");
          const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
          assert.equal(output.length, 192);
          for (let pixel = 0; pixel < 24; pixel++) {
            for (let channel = 0; channel < 4; channel++) {
              const expected = (pixel >> channel) & 1 ? 65535 : 0;
              assert.equal(output.readUInt16LE(pixel * 8 + channel * 2), expected, `pixel ${pixel}, channel ${channel}`);
            }
          }
          if (source === "/in.raw") assert.deepEqual(Buffer.from(await readFuseFile(fs, source)), input);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}

for (const route of ["stdin", "file", "stdout"]) {
  test(`bundled ffmpeg retains GBRAP ${route} byte limits`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new Uint8Array(192);
    const errors: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const result = await createFfmpegCommand({ limits: route === "stdin" ? { maxInputBytes: 191 }
        : route === "file" ? { maxFileBytes: 191 } : { maxOutputBytes: 191 } }).execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gbrap10le",
          "-video_size", "4x2", "-framerate", "4", "-i", route === "stdin" ? "pipe:0" : "/in.raw",
          "-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", "rgba64le", "-f", "rawvideo",
          route === "stdout" ? "pipe:1" : "/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {
          for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
        })(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      const error = Buffer.concat(errors).toString();
      assert.equal(result.exitCode, 1, error);
      assert.ok(error.includes(`${route === "stdin" ? "input" : route === "file" ? "file write" : "output"} limit exceeded`), error);
    } finally {
      await fs.destroy();
    }
  });
}
