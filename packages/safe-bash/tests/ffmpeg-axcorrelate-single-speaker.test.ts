import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4 recorded slow/fast results; n7.0.2 arithmetic for best/default.
// Double best uses separate square roots and produces -0.9999999999999998.
for (const [format, planar, bytesPerSample] of [["f32le", "fltp", 4], ["f64le", "dblp", 8]] as const) {
  for (const [algo, constant, offset] of [
    ["slow", 0, -1], ["fast", -1, 0.6],
    ["best", 0, bytesPerSample === 8 ? -0.9999999999999998 : -1],
    ["", 0, bytesPerSample === 8 ? -0.9999999999999998 : -1]
  ] as const) {
    for (const pattern of ["constant", "offset"]) {
      test(`bundled ffmpeg correlates FL/FR ${format} ${pattern} with ${algo || "default"}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = Buffer.alloc(65 * 2 * bytesPerSample);
        for (let frame = 0; frame < 65; frame++) {
          const samples = pattern === "constant" ? [0.125, -0.25]
            : frame % 2 === 0 ? [0.125, 0.375] : [0.375, 0.125];
          for (const [channel, value] of samples.entries()) {
            const position = (frame * 2 + channel) * bytesPerSample;
            if (bytesPerSample === 8) input.writeDoubleLE(value, position);
            else input.writeFloatLE(value, position);
          }
        }
        await writeFuseFile(fs, "/in", input);
        const expected = Buffer.alloc(16 * bytesPerSample);
        for (let frame = 0; frame < 16; frame++) {
          const value = pattern === "constant" ? constant : offset;
          if (bytesPerSample === 8) expected.writeDoubleLE(value, frame * bytesPerSample);
          else expected.writeFloatLE(value, frame * bytesPerSample);
        }
        // Explicitly relabeling both branches mono changes no input samples.
        for (const mono of [false, true]) {
          const graph = `[0:a]aformat=sample_fmts=${planar},asetnsamples=n=7:p=0,` +
            "channelsplit=channel_layout=stereo" + (mono
              ? "[l][r];[l]pan=mono|c0=c0[x];[r]pan=mono|c0=c0[y];"
              : "[x][y];") +
            `[x][y]axcorrelate=size=8${algo ? `:algo=${algo}` : ""},atrim=end_sample=16[o]`;
          let stderr = "";
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "error", "-y", "-f", format, "-ar", "8000", "-ac", "2", "-i", "/in",
              "-filter_complex", graph, "-map", "[o]", "-f", format, "/out"],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, `mono=${mono}`);
        }
      });
    }
  }
}
