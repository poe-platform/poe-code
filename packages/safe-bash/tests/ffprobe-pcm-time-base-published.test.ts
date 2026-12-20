import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 values: stream/packet/frame times multiply the double
// time base; container duration is independently rounded to integer microseconds.
for (const [rate, samples, duration, formatDuration] of [
  [16000, 9, "0.000563", "0.000563"],
  [48000, 51, "0.001062", "0.001063"]
] as const) for (const explicit of [false, true]) {
  test(`bundled ffprobe preserves PCM time-base rounding at ${rate}/${samples}, forced=${explicit}`, async () => {
    const bytes = Buffer.alloc(44 + samples * 2);
    bytes.set(Buffer.from("524946460000000057415645666d742010000000010001000000000000000000020010006461746100000000", "hex"));
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.writeUInt32LE(rate, 24);
    bytes.writeUInt32LE(rate * 2, 28);
    bytes.writeUInt32LE(samples * 2, 40);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", bytes);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: bytes.length, maxOutputBytes: 32768, memoryBytes: 32 * 1024 * 1024,
        timeoutMs: 1000
      } }).execute({
        command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "wav"] : []),
          "-show_entries", "format=duration:stream=duration,duration_ts:packet=duration_time:frame=duration_time",
          "-of", "json", "/in.wav"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { yield assert.fail("file input must not consume stdin"); } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), {
        packets_and_frames: [
          { type: "packet", duration_time: duration },
          { type: "frame", duration_time: duration }
        ],
        programs: [], stream_groups: [],
        streams: [{ duration_ts: samples, duration }],
        format: { duration: formatDuration }
      });
    } finally { await fs.destroy(); }
  });
}
