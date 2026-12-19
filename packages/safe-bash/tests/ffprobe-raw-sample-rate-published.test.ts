import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg 7 PCM reference: 1,600 s16le bytes contain 800 mono samples.
// At 8 kHz they span 0.1 seconds in two packets; the default is 44.1 kHz.
test("bundled ffprobe honors raw PCM sample rates for files and chunked stdin", async () => {
  const bytes = new Uint8Array(1600);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.raw", bytes);
    for (const input of ["/input.raw", "pipe:0"]) {
      for (const sampleRate of [undefined, 8000]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", args: ["-v", "error", "-f", "s16le",
            ...(sampleRate === undefined ? [] : ["-sample_rate", String(sampleRate)]),
            "-count_packets", "-show_entries",
            "stream=codec_name,sample_rate,channels,channel_layout,width,height,pix_fmt,time_base,nb_read_packets:packet=duration,duration_time,size",
            "-of", "json", input],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            assert.equal(input, "pipe:0", "file input must not consume stdin");
            for (let offset = 0; offset < bytes.length; offset += 127) yield bytes.subarray(offset, offset + 127);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const report = JSON.parse(stdout);
        assert.deepEqual(report.streams, [{ codec_name: "pcm_s16le", sample_rate: String(sampleRate ?? 44100),
          channels: 1, channel_layout: "mono", time_base: `1/${sampleRate ?? 44100}`, nb_read_packets: sampleRate === undefined ? "1" : "2" }]);
        assert.deepEqual(report.packets, sampleRate === undefined
          ? [{ duration: 800, duration_time: "0.018141", size: "1600" }]
          : [{ duration: 512, duration_time: "0.064000", size: "1024" },
            { duration: 288, duration_time: "0.036000", size: "576" }]);
      }
    }
  } finally {
    await fs.destroy();
  }
});

for (const stop of ["input", "work", "memory", "cancel"] as const) {
  test(`bundled raw PCM probing preserves caller ${stop} limits`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error(`caller ${stop} limit`);
    let reserved = 0, started = false, retired = false, stdout = "", stderr = "";
    try {
      const execution = Promise.resolve(createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-f", "s16le", "-sample_rate", "8000",
          "-count_packets", "-show_entries", "stream=sample_rate,nb_read_packets", "-of", "json", "pipe:0"],
        fs, cwd: "/", env: {}, signal: controller.signal,
        stdin: { async *[Symbol.asyncIterator]() {
          try {
            started = true;
            if (stop === "cancel") controller.abort(reason);
            yield new Uint8Array(1600);
          } finally { retired = true; }
        } },
        checkBudget() { if (stop === "work" && started) throw reason; },
        inputBudget: { maxBytes: 1599, check(bytes) { if (stop === "input" && bytes > 1599) throw reason; } },
        memoryBudget: { reserve(bytes) {
          if (stop === "memory") throw reason;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      }));
      if (stop !== "memory") await assert.rejects(execution, error => error === reason);
      else {
        assert.equal((await execution).exitCode, 1);
        assert.ok(stderr.includes(reason.message), stderr);
      }
      // Native FFprobe may open the JSON object before its first input read.
      assert.ok(stdout === "" || stdout === "{\n", stdout);
      assert.equal(reserved, 0);
      assert.equal(started, stop !== "memory");
      assert.equal(retired, started);
    } finally {
      await fs.destroy();
    }
  });
}
