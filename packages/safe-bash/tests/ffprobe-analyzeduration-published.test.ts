import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

for (const samples of [800, 80000]) {
  test(`bundled ffprobe bounds analysis time without trimming ${samples} WAV samples`, async () => {
    // PCM s16le, mono, 8 kHz; the short case matches the reported 0.1-second WAV.
    const bytes = new Uint8Array(44 + samples * 2);
    bytes.set([
      82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69,
      102, 109, 116, 32, 16, 0, 0, 0, 1, 0, 1, 0,
      64, 31, 0, 0, 128, 62, 0, 0, 2, 0, 16, 0,
      100, 97, 116, 97, 0, 0, 0, 0
    ]);
    const header = new DataView(bytes.buffer);
    header.setUint32(4, bytes.length - 8, true);
    header.setUint32(40, samples * 2, true);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.wav", bytes);
      for (const input of ["/input.wav", "pipe:0"]) {
        for (const duration of [undefined, 0, 1000000, 1]) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand().execute({
            command: "ffprobe", args: ["-v", samples === 800 ? "error" : "debug",
              ...(duration === undefined ? [] : ["-analyzeduration", String(duration)]),
              "-count_packets", "-show_entries",
              "stream=codec_name,sample_rate,channels,channel_layout,width,height,pix_fmt,nb_read_packets:packet=duration",
              "-of", "json", input],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              if (input !== "pipe:0") throw new Error("File input must not consume stdin");
              for (let offset = 0; offset < bytes.length; offset += 4096) yield bytes.subarray(offset, offset + 4096);
            } },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          const label = `${input}, analyzeduration=${duration ?? "default"}`;
          assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
          const report = JSON.parse(stdout);
          assert.deepEqual(report.streams, [{ codec_name: "pcm_s16le", sample_rate: "8000", channels: 1,
            nb_read_packets: String(Math.ceil(samples / 512)) }], label);
          assert.equal(report.packets.reduce((total: number, packet: { duration: number }) => total + packet.duration, 0), samples, label);
          if (samples === 800) assert.equal(stderr, "", label);
          else {
            const discovery = stderr.split("\n").find(line => line.includes("After avformat_find_stream_info()"));
            assert.ok(discovery, stderr);
            assert.ok(discovery.endsWith(`frames:${duration === 1 ? 3 : duration === 1000000 ? 18 : 50}`), discovery);
            if (duration) {
              assert.ok(stderr.includes(`max_analyze_duration ${duration} reached at ${duration === 1 ? 64000 : 1024000} microseconds`), stderr);
            } else assert.ok(!stderr.includes("max_analyze_duration"), stderr);
          }
        }
      }
    } finally {
      await fs.destroy();
    }
  });
}

for (const limit of ["input", "operation", "memory", "cancellation"] as const) {
  test(`analysis duration preserves the caller's ${limit} limit`, async () => {
    const fs = createMemoryFuseFileSystem();
    const abort = new AbortController();
    const reason = new Error("caller stopped analysis");
    let reserved = 0, stderr = "";
    try {
      const execution = createFfprobeCommand({ limits: {
        ...(limit === "input" ? { maxInputBytes: 1 } : {}),
        ...(limit === "operation" ? { maxOperations: 1 } : {})
      } }).execute({
        command: "ffprobe", args: ["-analyzeduration", "1", "-show_streams", "pipe:0"],
        fs, cwd: "/", env: {}, signal: abort.signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (limit === "cancellation") abort.abort(reason);
          yield new Uint8Array(44);
        } },
        memoryBudget: { reserve(bytes) {
          if (limit === "memory") throw reason;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } },
        stdout: { async write() { assert.fail("Rejected analysis must not produce a report"); } },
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
