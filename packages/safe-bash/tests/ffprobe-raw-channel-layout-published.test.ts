import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg 7 PCM reference: 1,600 s16le bytes contain 800 mono or 400 stereo
// samples. Stereo fits in one packet at both the default 44.1 kHz and 8 kHz.
test("bundled ffprobe applies raw PCM channel layouts to descriptors and sample counts", async () => {
  const bytes = new Uint8Array(1600);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.raw", bytes);
    for (const input of ["/input.raw", "pipe:0"]) {
      for (const { options, channels, rate, samples, duration } of [
        { options: [], channels: 1, rate: 44100, samples: 800, duration: "0.018141" },
        { options: ["-ch_layout", "stereo"], channels: 2, rate: 44100, samples: 400, duration: "0.009070" },
        { options: ["-sample_rate", "8000", "-ch_layout", "stereo"], channels: 2, rate: 8000, samples: 400, duration: "0.050000" }
      ]) {
        let stdout = "", stderr = "", reserved = 0;
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", args: ["-v", "error", "-f", "s16le", ...options,
            "-count_packets", "-show_entries",
            "stream=codec_name,sample_rate,channels,channel_layout,width,height,pix_fmt,time_base,nb_read_packets:packet=duration,duration_time,size",
            "-of", "json", input],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            assert.equal(input, "pipe:0", "file input must not consume stdin");
            for (let offset = 0; offset < bytes.length; offset += 127) yield bytes.subarray(offset, offset + 127);
          } },
          memoryBudget: { reserve(size) {
            reserved += size;
            return () => { reserved -= size; };
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.equal(reserved, 0);
        const report = JSON.parse(stdout);
        assert.deepEqual(report.streams, [{ codec_name: "pcm_s16le", sample_rate: String(rate),
          channels, channel_layout: channels === 1 ? "mono" : "stereo", time_base: `1/${rate}`, nb_read_packets: "1" }]);
        assert.deepEqual(report.packets, [{ duration: samples, duration_time: duration, size: "1600" }]);
      }
    }
  } finally {
    await fs.destroy();
  }
});

for (const limit of ["input", "operation", "memory", "cancellation"] as const) {
  test(`raw PCM channel layouts retain the caller's ${limit} limit`, async () => {
    const fs = createMemoryFuseFileSystem();
    const abort = new AbortController();
    const reason = new Error("caller stopped raw PCM probing");
    let reserved = 0, stderr = "";
    try {
      const execution = createFfprobeCommand({ limits: {
        ...(limit === "input" ? { maxInputBytes: 1599 } : {}),
        ...(limit === "operation" ? { maxOperations: 1 } : {})
      } }).execute({
        command: "ffprobe", args: ["-v", "error", "-f", "s16le", "-ch_layout", "stereo",
          "-count_packets", "-show_entries", "stream=channels,channel_layout,nb_read_packets", "-of", "json", "pipe:0"],
        fs, cwd: "/", env: {}, signal: abort.signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (limit === "cancellation") abort.abort(reason);
          yield new Uint8Array(1600);
        } },
        memoryBudget: { reserve(size) {
          if (limit === "memory") throw reason;
          reserved += size;
          return () => { reserved -= size; };
        } },
        stdout: { async write() {} },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      if (limit === "cancellation") await assert.rejects(Promise.resolve(execution), error => error === reason);
      else {
        assert.equal((await execution).exitCode, 1);
        assert.ok(stderr.includes(limit === "memory" ? reason.message : `Media ${limit} limit exceeded`), stderr);
      }
      assert.equal(reserved, 0);
    } finally {
      await fs.destroy();
    }
  });
}
