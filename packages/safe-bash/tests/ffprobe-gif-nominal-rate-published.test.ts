import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 rates. GIF nominal rates come from timestamp estimation,
// while average rates use the mean delay truncated to whole centiseconds.
for (const [delays, nominal, average] of [
  [[3, 3, 3, 3], "33/1", "100/3"],
  [[7, 7, 7, 7], "343/12", "100/7"],
  [[2, 3, 2, 3], "39/1", "50/1"],
  [[2, 17, 5, 20], "41/1", "100/11"],
  [Array(12).fill(3), "33/1", "100/3"],
  [Array(12).fill(7), "343/12", "100/7"],
  [[2, 17, 5, 20, 2, 17, 5, 20, 2, 17, 5, 20], "59/1", "100/11"],
  [[10, 90, 10], "10/1", "25/9"]
] as const) {
  test(`bundled FFprobe estimates GIF nominal rate for delays ${delays}`, async t => {
    // A complete 4x4 GIF image packet; only its centisecond delay varies.
    const packets = delays.map(delay => {
      const packet = Buffer.from("21f904000a0000002c0000000004000400000204848f090500", "hex");
      packet.writeUInt16LE(delay, 4);
      return packet;
    });
    const bytes = Buffer.concat([
      Buffer.from("47494638396104000400f00000ff0000000000", "hex"),
      ...packets, Buffer.from([0x3b])
    ]);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/clip.gif", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 2048 } }).execute({
      command: "ffprobe", args: ["-v", "error", "-f", "gif", "-show_entries",
        "stream=duration_ts,duration,start_pts,start_time,r_frame_rate,avg_frame_rate,time_base,bit_rate,nb_frames",
        "-of", "json", "/clip.gif"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const duration = delays.reduce((sum, delay) => sum + delay, 0);
    assert.deepEqual(JSON.parse(stdout), {
      programs: [], stream_groups: [],
      streams: [{ r_frame_rate: nominal, avg_frame_rate: average, time_base: "1/100",
        start_pts: 0, start_time: "0.000000", duration_ts: duration,
        duration: (duration / 100).toFixed(6), nb_frames: String(delays.length) }]
    });
  });
}
