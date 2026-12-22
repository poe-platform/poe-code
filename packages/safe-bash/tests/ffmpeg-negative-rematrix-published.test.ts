import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 PCM16: isolated speakers, clipping, quiet and mixed frames.
for (const { channels, layout, expected } of [
  { channels: 2, layout: "mono", expected: [23169, 23170, 32767, -32768, 28284, -28284, 1, -1, -873] },
  { channels: 6, layout: "stereo", expected: [32767, 0, 0, 32767, 23169, 23169, 0, 0, 23170, 0, 0, 23170,
    -32768, -32768, 32767, 32767, 32767, 32767, -32768, -32768, 2, 2, -2, -2, 17307, -8852] },
  { channels: 8, layout: "stereo", expected: [32767, 0, 0, 32767, 23169, 23169, 0, 0, 23170, 0, 0, 23170,
    23171, 0, 0, 23171, -28794, -28794, 28791, 28791, 32767, 32767, -32768, -32768, 3, 3, -3, -3, 26078, -18496] }
]) {
  test(`bundled ffmpeg normalizes ${channels}-channel downmix coefficients with negative rematrix_volume`, async () => {
    const frames = [
      ...Array.from({ length: channels }, (_, speaker) =>
        Array.from({ length: channels }, (_, channel) => channel === speaker ? 32767 : 0)),
      ...[32767, -32768, 20000, -20000, 1, -1].map(sample => Array<number>(channels).fill(sample)),
      [5000, -6234, 7468, -8702, 9936, -11170, 12404, -13638].slice(0, channels)
    ];
    const input = Buffer.alloc(frames.length * channels * 2);
    frames.flat().forEach((sample, index) => input.writeInt16LE(sample, index * 2));
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
          "-i", "/in", "-af", `aresample=ochl=${layout}:rematrix_volume=-1`, "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, expected.length * 2);
      assert.deepEqual(Array.from({ length: expected.length }, (_, index) => output.readInt16LE(index * 2)), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
