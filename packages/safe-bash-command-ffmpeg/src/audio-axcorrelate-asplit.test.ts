import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

// FFmpeg 7's split activation queues both outputs before axcorrelate runs.
// With fltp negotiated before the split, neither branch needs a converter.
// Identical nonzero inputs have correlation 1, including the zero-padded tail.
for (const [length, size] of [[1, 2], [2, 2], [7, 8], [8, 8], [15, 16], [16, 16], [17, 16], [33, 8]] as const) {
  for (const packet of [3, 7]) {
    it(`axcorrelate consumes both ready asplit inputs (${length} samples, window ${size}, packets ${packet})`, async () => {
      const input = Buffer.alloc(length * 2);
      for (let i = 0; i < length; i++) input.writeInt16LE(i % 2 ? 8192 : -8192, i * 2);
      const fs = Volume.fromJSON({ "/in": input });
      const errors: Uint8Array[] = [];
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-filter_complex", `[0:a]aformat=sample_fmts=fltp,asetnsamples=n=${packet}:p=0,asplit=2[a][b];` +
            `[a][b]axcorrelate=size=${size}:algo=fast[o]`, "-map", "[o]", "-f", "s16le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
      } as never, fs);
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(fs.readFileSync("/out"), Buffer.alloc(length * 2, Buffer.from([0xff, 0x7f])));
    });
  }
}
