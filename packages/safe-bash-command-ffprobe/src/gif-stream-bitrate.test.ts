import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "./fixtures/gif-probe-score.json" with { type: "json" };

// Recorded FFprobe 7.0.2: GIF bitrate belongs to the format, never the stream.
for (const [index, fixture] of fixtures.entries()) for (const explicit of [false, true]) {
  it(`omits GIF stream bitrate for ${fixture.name}, explicit=${explicit}`, async () => {
    const bytes = Buffer.from(fixture.hex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/clip.gif", bytes);
      const args = ["-v", "error", ...(explicit ? ["-f", "gif"] : []), "-show_entries",
        "stream=duration_ts,duration,start_pts,start_time,avg_frame_rate,time_base,bit_rate,nb_frames:format=duration,size,bit_rate",
        "-of", "json", "/clip.gif"];
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: 32768, maxOutputBytes: 2048, maxMemoryBytes: 8388608, maxCpuMs: 1000, maxFrames: 12
      } }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      const expected = {
        programs: [], stream_groups: [],
        streams: [{ duration_ts: index === 0 ? 8 : 36, duration: fixture.format.duration,
          start_pts: 0, start_time: "0.000000", avg_frame_rate: index === 0 ? "50/1" : "100/3",
          time_base: "1/100", nb_frames: index === 0 ? "4" : "12" }],
        format: { duration: fixture.format.duration, size: fixture.format.size, bit_rate: fixture.format.bit_rate }
      };
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(JSON.parse(stdout)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    } finally { await fs.destroy(); }
  });
}
