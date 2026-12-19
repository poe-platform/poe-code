import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

test("bundled ffprobe enforces the WAV packet-size range for files and stdin", async () => {
  // FFmpeg 7 WAV reference: 800 mono s16le samples at 8 kHz (1,644 bytes).
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] });
  assert.equal(bytes.length, 1644);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.wav", bytes);
    for (const input of ["/input.wav", "pipe:0"]) {
      for (const format of [[], ["-f", "wav"]]) {
        for (const size of [undefined, 0, 400, 4194304, 4194305]) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand().execute({
            command: "ffprobe", args: ["-v", "error", ...format,
              ...(size === undefined ? [] : ["-max_size", String(size)]), "-count_packets",
              "-show_entries", "stream=codec_name,sample_rate,channels,channel_layout,width,height,pix_fmt,nb_read_packets",
              "-of", "json", input],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              assert.equal(input, "pipe:0", "file input must not consume stdin");
              for (let offset = 0; offset < bytes.length; offset += 127) yield bytes.subarray(offset, offset + 127);
            } },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          const label = `${input}, ${format.join(" ") || "detected"}, max_size=${size ?? "default"}`;
          if (size === 4194305) {
            assert.equal(result.exitCode, 1, label);
            assert.ok(stderr.includes("max_size"), stderr);
            assert.ok(stderr.includes("out of range [0 - 4.1943e+06]"), stderr);
            assert.equal(stdout.includes('"codec_name"'), false, label);
            continue;
          }
          assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
          assert.equal(stderr, "", label);
          assert.deepEqual(JSON.parse(stdout).streams, [{
            codec_name: "pcm_s16le", sample_rate: "8000", channels: 1,
            nb_read_packets: size === 400 ? "4" : size === 4194304 ? "1" : "2"
          }], label);
        }
      }
    }
  } finally {
    await fs.destroy();
  }
});

test("bundled ffprobe keeps the GIF max_size range separate from WAV", async () => {
  const bytes = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.gif", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-max_size", "4194305", "-count_packets",
        "-show_entries", "stream=codec_name,nb_read_packets", "-of", "json", "/input.gif"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout).streams, [{ codec_name: "gif", nb_read_packets: "1" }]);
  } finally {
    await fs.destroy();
  }
});
