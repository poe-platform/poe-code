import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 PCM16: each 7.1 speaker, clipping, quiet and mixed frames.
const frames = [
  ...Array.from({ length: 8 }, (_, speaker) =>
    Array.from({ length: 8 }, (_, channel) => channel === speaker ? 32767 : 0)),
  ...[32767, -32768, 20000, -20000, 1, -1].map(sample => Array<number>(8).fill(sample)),
  [5000, -6234, 7468, -8702, 9936, -11170, 12404, -13638]
];
const stereo = [10498, 0, 0, 10498, 7424, 7424, 0, 0, 7423, 0, 0, 7423, 7423, 0, 0, 7423,
  32767, 32767, -32768, -32768, 20000, 20000, -20000, -20000, 1, 1, -1, -1, 8355, -5925];

for (const filter of ["aformat=channel_layouts", "aresample=ochl"]) {
  test(`bundled ffmpeg ${filter} shares the 7.1 center coefficient in stereo`, async () => {
    const input = Buffer.alloc(frames.length * 8 * 2);
    frames.flat().forEach((sample, index) => input.writeInt16LE(sample, index * 2));
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      for (const layout of ["stereo", "7.1"]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "8",
            "-i", "/in", "-af", `${filter}=${layout}`, "-f", "s16le", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        const expected = layout === "stereo" ? stereo : frames.flat();
        assert.equal(output.length, expected.length * 2);
        assert.deepEqual(Array.from({ length: expected.length }, (_, index) => output.readInt16LE(index * 2)), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.equal(reserved, 0);
      }
    } finally { await fs.destroy(); }
  });
}
