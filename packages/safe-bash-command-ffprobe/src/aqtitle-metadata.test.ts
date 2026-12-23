import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded with native FFprobe 7.0.2: AQTitle cue ends do not declare
// stream duration/frame count or container start/duration.
const bytes = new TextEncoder().encode("-->> 25\nHello world\n-->> 75\nSecond line\n-->> 125\n\n");

for (const forced of [false, true]) for (const packets of [false, true]) {
  it(`omits undeclared AQTitle metadata (forced=${forced}, packets=${packets})`, async () => {
    const args = ["-v", "error", ...(forced ? ["-f", "aqtitle"] : []), "-count_packets",
      "-show_entries", "stream=index,codec_name,codec_type,time_base,start_pts,start_time,duration_ts,duration,nb_frames,nb_read_packets"
        + ":format=format_name,start_time,duration" + (packets ? ":packet=pts,pts_time,duration,duration_time" : ""),
      "-of", "json", "/in.aqt"];
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      await writeFuseFile(fs, "/in.aqt", bytes);
      const result = await createFfprobeCommand({ limits: {
        maxCpuMs: 5000, maxMemoryBytes: 64 * 1024 * 1024,
        maxInputBytes: 2 * 1024 * 1024, maxOutputBytes: 2 * 1024 * 1024
      } }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      const expected = {
        ...(packets ? { packets: [
          { pts: 25, pts_time: "1.000000", duration: 50, duration_time: "2.000000" },
          { pts: 75, pts_time: "3.000000", duration: 50, duration_time: "2.000000" }
        ] } : {}),
        programs: [], stream_groups: [],
        streams: [{ index: 0, codec_name: "text", codec_type: "subtitle", time_base: "1/25",
          start_pts: 25, start_time: "1.000000", nb_read_packets: "2" }],
        format: { format_name: "aqtitle" }
      };
      expect(JSON.parse(output)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    } finally {
      await fs.destroy();
    }
  });
}
