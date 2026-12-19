import { expect, it, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import { parseReadIntervals } from "./read-intervals.js";

// FFmpeg n7.1 av_parse_time: integer clock fields, bounded minutes/seconds,
// fractions truncated to microseconds, and signed 64-bit duration bounds.
it.each([
  "1:60", "0:00:60", "0.5:00", "60:00", "1:60:00", "1:0.5:00",
  "1:000", "10000:00:00", ".5", "1..5", "1:", "1:2:3:4"
])("rejects malformed interval time %s at either endpoint", time => {
  expect(() => parseReadIntervals(`${time}%+1`)).toThrow("Invalid read interval time");
  expect(() => parseReadIntervals(`0%+${time}`)).toThrow("Invalid read interval time");
});

it.each([
  ["1:59%+1", 119, 1], ["1%+0.5", 1, 0.5], ["-1.25%+1", -1.25, 1],
  ["1:02:03.123456%+1us", 3723.123456, 0.000001],
  ["1500ms%+250000us", 1.5, 0.25], ["1.1234569s%+1", 1.123456, 1],
  ["1.2349ms%+1", 0.001234, 1], ["1.9us%+1", 0.000001, 1],
  ["-0.0000019%+1", -0.000001, 1], ["1.%+1", 1, 1],
  ["%+#2", undefined, 2], ["+1%+#0", 1, 0]
])("preserves valid interval %s", (value, start, end) => {
  expect(parseReadIntervals(value)).toEqual([{
    start, end, relativeStart: value.startsWith("+"), relativeEnd: true, packets: value.includes("#")
  }]);
});

it.each(["9223372036854.775808", "-9223372036854.775808", "9223372036854775808us", "9223372036854776ms", "9".repeat(400)])(
  "rejects overflowing interval time %s", time => {
    expect(() => parseReadIntervals(`${time}%+1`)).toThrow("Invalid read interval time");
  }
);

it.each(["9223372036854.775807", "9223372036854775807us", "9223372036854775.807ms"])(
  "accepts the maximum microsecond duration %s", time => {
    expect(parseReadIntervals(`${time}%+1`)[0]!.start).toBe(Number(9223372036854775807n) / 1e6);
  }
);

it.each(["1:60%+1", "0:00:60%+1", "0.5:00%+1"])(
  "rejects %s before opening input, reading stdin, or allocating backing", async interval => {
    const fs = createMemoryFuseFileSystem();
    const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] });
    await writeFuseFile(fs, "/input.wav", bytes);
    const open = vi.spyOn(fs, "open"), stdin = vi.fn();
    let stdout = "", stderr = "";
    try {
      for (const input of ["/input.wav", "-"]) {
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(["-read_intervals", interval, "-show_packets", input]),
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { stdin(); yield bytes; } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode).toBe(1);
        expect(stdout).toBe("");
        expect(stderr).toContain("Invalid read interval time");
        expect(open).not.toHaveBeenCalled();
        expect(stdin).not.toHaveBeenCalled();
      }
    } finally { open.mockRestore(); await fs.destroy(); }
  }
);

// Recorded FFmpeg n7.0.2 boundaries for 3x2 RGB24 packets at 5 fps.
it.each([
  ["%0.4000009", [0, 1]], ["%400.0009ms", [0, 1]],
  ["%400000.9us", [0, 1]], ["%0.4000004", [0, 1]],
  ["0.2%+0.2000009", [1]], ["%0.4000010", [0, 1, 2]],
  ["0.2%+0.2000010", [1, 2]]
])("truncates interval %s before applying the exclusive packet cutoff", async (interval, pts) => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/in.raw", new Uint8Array(18 * 10));
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments([
        "-v", "error", "-f", "rawvideo", "-video_size", "3x2", "-pixel_format", "rgb24",
        "-framerate", "5", "-read_intervals", interval,
        "-show_entries", "packet=pts,dts,duration,pos,size", "-of", "json", "/in.raw"
      ]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ packets: pts.map(pts => ({
      pts, dts: pts, duration: 1, pos: String(pts * 18), size: "18"
    })) });
  } finally { await fs.destroy(); }
});
