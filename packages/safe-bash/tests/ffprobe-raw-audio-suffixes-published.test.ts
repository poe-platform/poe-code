import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg 7 pcmdec.c suffixes on little-endian platforms. 4,113 mono samples
// cross the default 4,096-sample packet boundary without a large fixture.
for (const [suffix, format, width, explicit] of [
  ["sb", "s8", 1, false],
  ["ub", "u8", 1, false],
  ["al", "alaw", 1, false],
  ["ul", "mulaw", 1, false],
  ["sw", "s16le", 2, false],
  ["uw", "u16le", 2, false],
  ["raw", "s16le", 2, true],
  ["sb", "s16le", 2, true]
] as const) {
  test(`bundled ffprobe reads .${suffix} as ${format}${explicit ? " with explicit format" : " automatically"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const filename = `/input.${suffix}`;
    try {
      await writeFuseFile(fs, filename, new Uint8Array(4113 * width));
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", format] : []),
          "-show_streams", "-show_format", "-show_packets", "-show_frames",
          "-count_packets", "-count_frames", "-of", "json", filename],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { return { async next() { assert.fail("file input must not consume stdin"); } }; } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const report = JSON.parse(stdout);
      assert.equal(report.format.format_name, format);
      assert.equal(report.format.size, String(4113 * width));
      assert.equal(report.streams.length, 1);
      const stream = report.streams[0];
      assert.equal(stream.codec_name, `pcm_${format}`);
      assert.equal(stream.sample_rate, "44100");
      assert.equal(stream.channels, 1);
      assert.equal(stream.time_base, "1/44100");
      assert.equal(stream.duration_ts, 4113);
      assert.equal(stream.nb_read_packets, "2");
      assert.equal(stream.nb_read_frames, "2");
      assert.deepEqual(report.packets_and_frames.map((record: {
        type: string; pts: number; size?: string; nb_samples?: number;
      }) => [record.type, record.pts, record.size ?? record.nb_samples]), [
        ["packet", 0, String(4096 * width)], ["frame", 0, 4096],
        ["packet", 4096, String(17 * width)], ["frame", 4096, 17]
      ]);
    } finally {
      await fs.destroy();
    }
  });
}

test("bundled ffprobe does not guess raw audio from an unknown suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.unknown", new Uint8Array(4113));
    let stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-show_streams", "-of", "json", "/input.unknown"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { return { async next() { assert.fail("file input must not consume stdin"); } }; } },
      stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("Invalid data found when processing input"), stderr);
  } finally {
    await fs.destroy();
  }
});
