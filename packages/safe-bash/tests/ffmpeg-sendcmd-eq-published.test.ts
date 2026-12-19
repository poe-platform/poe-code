import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Six 8x8 yuv444p frames at 4 fps. Hashes are recorded FFmpeg n7.0.2 output.
const input = Uint8Array.from({ length: 6 * 192 }, (_, i) =>
  (19 + 23 * Math.floor(i / 192) + 43 * Math.floor(i % 192 / 64) +
    17 * Math.floor(i % 64 / 8) + 11 * (i % 8)) % 256);

for (const [time, hash] of [
  [0, "c625fc349caac5b2f435406961cc620d751f5eb7083fdfca3e9e751338810b8f"],
  [0.25, "425e74692c2fb581988b6c7897e7ddb3fc007201626e5bdcb5f083c01c808b1b"],
  [0.75, "bbe318e32c66119300cd3157fcbf4a90b087a213d9f701385f8466958424449a"]
] as const) {
  for (const option of ["commands", "c"]) {
    test(`bundled ffmpeg sendcmd ${option} changes eq brightness at ${time}s`, async () => {
      const fs = createMemoryFuseFileSystem();
      const errors: Uint8Array[] = [];
      let reserved = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
            "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-vf",
            `sendcmd=${option}='${time} eq brightness 0.25',eq=brightness=0`,
            "-vsync", "0", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(reserved, 0, "command releases its memory reservation");
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, input.length);
        assert.equal(createHash("sha256").update(output).digest("hex"), hash);
        for (let frame = 0; frame < 6; frame++) {
          const start = frame * 192;
          const luma = input.slice(start, start + 64);
          const expected = frame / 4 < time ? luma : luma.map(value => Math.min(255, value + 63));
          assert.deepEqual(output.subarray(start, start + 64), expected, `frame ${frame} luma`);
          assert.deepEqual(output.subarray(start + 64, start + 192),
            input.subarray(start + 64, start + 192), `frame ${frame} chroma`);
        }
        assert.deepEqual(await readFuseFile(fs, "/in"), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
