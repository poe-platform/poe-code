import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";

// FFprobe n7.0.2 reports 24 raw bits in s32 for tone.flac; the other fixtures are 16-bit.
for (const [fixture, sampleFormat, rawBits] of [
  ["safe-bash-command-audio/tone.flac", "s32", "24"],
  ["audio-ast/id3-prefix-base.flac", "s16", "16"],
  ["unknown-duration.flac", "s16", "16"]
] as const) for (const explicit of [false, true]) for (const stdin of [false, true]) {
  test(`bundled ffprobe preserves FLAC ${sampleFormat}/${rawBits} for ${fixture} (${explicit ? "explicit" : "automatic"}, ${stdin ? "stdin" : "file"})`, async () => {
    const bytes = await readFile(new URL(`../../../safe-bash-command-ffprobe/src/fixtures/${fixture}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      if (!stdin) await writeFuseFile(fs, "/tone.flac", bytes);
      const result = await createFfprobeCommand().execute({
        command: "ffprobe",
        args: ["-v", "error", ...(explicit ? ["-f", "flac"] : []), "-show_streams", "-show_format", "-of", "json", stdin ? "pipe:0" : "/tone.flac"],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (stdin) for (let offset = 0; offset < bytes.length; offset += 97) yield bytes.subarray(offset, offset + 97);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      const probe = JSON.parse(output);
      assert.equal(probe.streams.length, 1);
      assert.equal(probe.streams[0].codec_name, "flac");
      assert.equal(probe.streams[0].sample_fmt, sampleFormat);
      assert.equal(probe.streams[0].bits_per_sample, 0);
      assert.equal(probe.streams[0].bits_per_raw_sample, rawBits);
      assert.equal(probe.format.format_name, "flac");
    } finally { await fs.destroy(); }
  });
}

for (const replayGain of [false, true]) {
  test(`bundled ffprobe retains FLAC precision with selected side data (${replayGain ? "Replay Gain" : "untagged"})`, async () => {
    let bytes = await readFile(new URL("../../../safe-bash-command-ffprobe/src/fixtures/unknown-duration.flac", import.meta.url));
    if (replayGain) {
      const header = Buffer.from(bytes.subarray(0, 42));
      const comment = Buffer.from("REPLAYGAIN_TRACK_GAIN=-6.00 dB");
      const block = Buffer.alloc(16);
      block[0] = 4 | (header[4]! & 128);
      block.writeUIntBE(comment.length + 12, 1, 3);
      block.writeUInt32LE(1, 8);
      block.writeUInt32LE(comment.length, 12);
      header[4]! &= 127;
      bytes = Buffer.concat([header, block, comment, bytes.subarray(42)]);
    }
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      await writeFuseFile(fs, "/in.flac", bytes);
      const result = await createFfprobeCommand().execute({
        command: "ffprobe",
        args: ["-v", "error", "-show_entries", "stream=bits_per_sample,bits_per_raw_sample:stream_side_data=side_data_type", "-of", "json", "/in.flac"],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      assert.deepEqual(JSON.parse(output).streams, [{
        bits_per_sample: 0, bits_per_raw_sample: "16",
        ...(replayGain ? { side_data_list: [{ side_data_type: "Replay Gain" }] } : {})
      }]);
    } finally { await fs.destroy(); }
  });
}
