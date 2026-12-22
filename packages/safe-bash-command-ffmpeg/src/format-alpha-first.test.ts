import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/format-alpha-first.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: three RGBA packets at ticks 0, 1, 2 with alpha 69, 255, 255.
for (const entry of cases) {
  it(`preserves samples and timing through ${entry.format} without retaining another raster`, async () => {
    const peaks: number[] = [];
    for (const filter of ["null", `format=${entry.format},null,format=rgba`]) {
      for (const outputFormat of ["framecrc", "rawvideo"]) {
        const input = Buffer.from(entry.inputHex, "hex");
        const volume = Volume.fromJSON({ "/in": input });
        const args = [...entry.args];
        args[args.indexOf("-vf") + 1] = filter;
        args[args.lastIndexOf("-f") + 1] = outputFormat;
        let stderr = "", retained = 0, peak = 0;
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) {
            retained += bytes;
            peak = Math.max(peak, retained);
            return () => { retained -= bytes; };
          } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(volume.readFileSync("/out"), outputFormat === "framecrc" ? Buffer.from(entry.expected) : input);
        assert.equal(retained, 0);
        peaks.push(peak);
      }
    }
    assert.deepEqual(peaks.slice(2), peaks.slice(0, 2));
  });

  it(`reports the ${entry.format} layout and packed checksum to downstream showinfo`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(entry.inputHex, "hex") });
    const args = [...entry.args];
    args[args.indexOf("-vf") + 1] = `format=pix_fmts=${entry.format},showinfo,format=rgba`;
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(stderr.includes(`fmt:${entry.format}`), stderr);
    assert.ok(stderr.includes(`checksum:${entry.checksum}`), stderr);
    assert.equal(volume.readFileSync("/out").toString(), entry.expected);
  });
}
