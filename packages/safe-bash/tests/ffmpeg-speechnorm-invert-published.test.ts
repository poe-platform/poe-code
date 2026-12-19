import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// PCM16 source-model vector: above, equal to, and below the threshold, then peak-capped.
for (const option of ["invert", "i"]) {
  it(`bundled speechnorm supports ${option} with an inclusive inverted threshold`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.alloc(8);
    [8192, -4096, 2048, -24576].forEach((sample, i) => input.writeInt16LE(sample, i * 2));
    const errors: Uint8Array[] = [];
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-af", `speechnorm=p=0.5:e=2:c=2:t=0.125:f=0.25:r=0.125:${option}=1`, "-f", "s16le", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      assert.deepEqual([0, 2, 4, 6].map(offset => output.readInt16LE(offset)), [14336, -7680, 4096, -16384]);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
