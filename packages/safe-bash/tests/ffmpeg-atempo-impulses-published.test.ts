import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2, one filter thread: identical PCM under default,
// scalar, SSE2, AVX and AVX2. The 1.25 and chained 0.8/1.25 cases have
// CPU-dependent alignment, so only these stable 0.75 cases are byte fixtures.
for (const [rate, inputFrames, outputFrames] of [[8000, 2017, 2273], [11025, 2773, 3285]] as const) {
  test(`bundled atempo preserves sparse stereo alignment at ${rate} Hz`, async () => {
    const input = Buffer.alloc(inputFrames * 4);
    for (const [frame, channel] of [[5, 0], [24, 1], [1022, 0], [1023, 1]] as const) {
      input.writeInt16LE(4096, frame * 4 + channel * 2);
    }
    const expected = Buffer.alloc(outputFrames * 4);
    for (const [frame, left, right] of [
      [5, 4095, 0], [24, 0, 4092], [958, 620, 0], [959, 0, 602],
      [1214, 4086, 0], [1215, 0, 4087]
    ] as const) {
      expected.writeInt16LE(left, frame * 4);
      expected.writeInt16LE(right, frame * 4 + 2);
    }
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", String(rate), "-ac", "2", "-i", "/in",
          "-af", "atempo=0.75", "-bitexact", "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    } finally {
      await fs.destroy();
    }
  });
}
