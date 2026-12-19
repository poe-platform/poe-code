import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [inputRate, filterRate] of [[8000, 8000], [1000, 1000], [8000, 16000]]) {
  for (const channels of [1, 2]) {
    for (const variable of ["SAMPLE_RATE", "SR"]) {
      test(`bundled asetpts resolves ${variable} at ${inputRate} -> ${filterRate} Hz (${channels} channels)`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = Buffer.alloc(80 * channels * 2);
        for (let i = 0; i < 80 * channels; i++) input.writeInt16LE(100 + 17 * i, i * 2);
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        // FFmpeg setpts binds both aliases to the negotiated input sample rate.
        // A false predicate sets PTS to zero, so aselect would discard the PCM.
        const rateFilter = inputRate === filterRate ? "" : `asetrate=${filterRate},`;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg",
          args: ["-v", "error", "-f", "s16le", "-ar", String(inputRate), "-ac", String(channels), "-i", "/in",
            "-af", `asetnsamples=n=8:p=0,asetpts=PTS+16,${rateFilter}asetpts=expr='eq(${variable},${filterRate})',aselect=expr='eq(pts,1)'`,
            "-f", "s16le", "/out"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      });
    }
  }
}
